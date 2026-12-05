import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface ObjectStorageAdapter {
  createPresignedPutUrl(
    key: string,
    mimeType: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  createPresignedGetUrl(
    key: string,
    filename: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  headObject(
    key: string,
  ): Promise<{ contentLength: number; contentType?: string }>;
}

@Injectable()
export class S3Service implements ObjectStorageAdapter, OnModuleInit {
  private readonly logger = new Logger(S3Service.name);
  private readonly bucket: string;
  private readonly internalClient: S3Client | null;
  private readonly presignClient: S3Client | null;

  constructor(configService: ConfigService) {
    this.bucket = configService.get<string>('S3_BUCKET', 'commonroom-uploads');
    const endpoint = configService.get<string>('S3_ENDPOINT');
    const publicEndpoint = configService.get<string>('S3_PUBLIC_ENDPOINT') ?? endpoint;
    const region = configService.get<string>('S3_REGION', 'us-east-1');
    const accessKeyId = configService.get<string>('S3_ACCESS_KEY_ID');
    const secretAccessKey = configService.get<string>('S3_SECRET_ACCESS_KEY');
    const forcePathStyle =
      configService.get<string>('S3_FORCE_PATH_STYLE', 'true') === 'true';

    if (endpoint && accessKeyId && secretAccessKey) {
      const credentials = { accessKeyId, secretAccessKey };
      this.internalClient = new S3Client({
        region,
        endpoint,
        forcePathStyle,
        credentials,
      });
      this.presignClient = new S3Client({
        region,
        endpoint: publicEndpoint,
        forcePathStyle,
        credentials,
      });
    } else {
      this.internalClient = null;
      this.presignClient = null;
    }
  }

  async onModuleInit(): Promise<void> {
    if (!this.internalClient) return;
    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
      );
    } catch {
      try {
        await this.internalClient.send(
          new CreateBucketCommand({ Bucket: this.bucket }),
        );
        this.logger.log(`Created S3/MinIO bucket "${this.bucket}"`);
      } catch (err: unknown) {
        this.logger.warn(
          `Bucket init skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  async createPresignedPutUrl(
    key: string,
    mimeType: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    if (!this.presignClient) {
      throw new Error('Object storage is not configured');
    }
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mimeType,
    });
    return getSignedUrl(this.presignClient, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async createPresignedGetUrl(
    key: string,
    filename: string,
    expiresInSeconds = 300,
  ): Promise<string> {
    if (!this.presignClient) {
      throw new Error('Object storage is not configured');
    }
    const safeFilename = filename.replace(/["\r\n]/g, '_');
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: `inline; filename="${safeFilename}"`,
    });
    return getSignedUrl(this.presignClient, command, {
      expiresIn: expiresInSeconds,
    });
  }

  async headObject(
    key: string,
  ): Promise<{ contentLength: number; contentType?: string }> {
    if (!this.internalClient) {
      throw new Error('Object storage is not configured');
    }
    const res = await this.internalClient.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return {
      contentLength: res.ContentLength ?? 0,
      contentType: res.ContentType,
    };
  }
}
