import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { S3Service } from './s3.service';

@Module({
  imports: [AuthModule],
  controllers: [FilesController],
  providers: [S3Service, FilesService],
  exports: [FilesService, S3Service],
})
export class FilesModule {}
