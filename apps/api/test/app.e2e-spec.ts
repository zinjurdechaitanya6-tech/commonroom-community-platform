import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ApiExceptionFilter } from '../src/common/filters/api-exception.filter';
import { S3Service } from '../src/files/s3.service';
import { PrismaService } from '../src/prisma/prisma.service';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set to a dedicated test database');
}

describe('Commonroom API (Jest/Supertest E2E)', () => {
  let app: import('@nestjs/common').INestApplication;
  let prisma: PrismaService;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let workspaceId: string | undefined;
  let aliceId: string | undefined;
  let bobId: string | undefined;

  const mockS3 = {
    createPresignedPutUrl: async (key: string) =>
      `https://minio.test/put/${encodeURIComponent(key)}`,
    createPresignedGetUrl: async (key: string) =>
      `https://minio.test/get/${encodeURIComponent(key)}`,
    headObject: async () => ({ contentLength: 128, contentType: 'text/plain' }),
  };

  beforeAll(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'e2e-jwt-secret-at-least-32-characters!';
    process.env.WEBHOOK_SECRET_ENCRYPTION_KEY =
      process.env.WEBHOOK_SECRET_ENCRYPTION_KEY ||
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(S3Service)
      .useValue(mockS3)
      .compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (workspaceId) {
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
    }
    if (aliceId) {
      await prisma.user.delete({ where: { id: aliceId } }).catch(() => {});
    }
    if (bobId) {
      await prisma.user.delete({ where: { id: bobId } }).catch(() => {});
    }
    await app.close();
  });

  it('covers auth rotation/CSRF, post, comment, vote, presigned upload, and seeded DM flow', async () => {
    const server = app.getHttpServer();

    // 1. Register Alice & Bob
    const regAlice = await request(server)
      .post('/auth/register')
      .send({
        email: `alice_${suffix}@example.com`,
        username: `alice_${suffix}`,
        displayName: 'Alice',
        password: 'password123',
      })
      .expect(201);
    aliceId = regAlice.body.user.id;
    const aliceToken = regAlice.body.accessToken;
    const setCookies = regAlice.headers['set-cookie'] as unknown as string[];
    const csrfPair = setCookies
      .find((c) => c.startsWith('commonroom_csrf='))!
      .split(';')[0];
    const csrfValue = csrfPair.split('=')[1];
    const refreshPair = setCookies
      .find((c) => c.startsWith('commonroom_refresh='))!
      .split(';')[0];

    // 2. Refresh without CSRF header -> 403
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', [refreshPair, csrfPair])
      .expect(403);

    // 3. Refresh with CSRF header -> 200 and rotates token
    const refreshed = await request(server)
      .post('/auth/refresh')
      .set('Cookie', [refreshPair, csrfPair])
      .set('X-CSRF-Token', csrfValue)
      .expect(200);
    expect(refreshed.body.accessToken).toBeTruthy();

    // 4. Replay old refresh token -> 401
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', [refreshPair, csrfPair])
      .set('X-CSRF-Token', csrfValue)
      .expect(401);

    const regBob = await request(server)
      .post('/auth/register')
      .send({
        email: `bob_${suffix}@example.com`,
        username: `bob_${suffix}`,
        displayName: 'Bob',
        password: 'password123',
      })
      .expect(201);
    bobId = regBob.body.user.id;
    const bobToken = regBob.body.accessToken;

    // 5. Seed workspace, category, and DM room
    const ws = await prisma.workspace.create({
      data: { name: `E2E WS ${suffix}`, slug: `e2e-ws-${suffix}` },
    });
    workspaceId = ws.id;

    await prisma.workspaceMembership.createMany({
      data: [
        { workspaceId: ws.id, userId: aliceId!, role: 'ADMIN' },
        { workspaceId: ws.id, userId: bobId!, role: 'MEMBER' },
      ],
    });

    const cat = await prisma.category.create({
      data: { workspaceId: ws.id, name: 'General', slug: 'general' },
    });

    const dmRoom = await prisma.room.create({
      data: {
        workspaceId: ws.id,
        type: 'DM',
        dmKey: [aliceId!, bobId!].sort().join(':'),
        participants: {
          create: [{ userId: aliceId! }, { userId: bobId! }],
        },
      },
    });

    // 6. Presign + complete file upload
    const presign = await request(server)
      .post(`/workspaces/${ws.id}/files/presign`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ filename: 'notes.txt', mimeType: 'text/plain', sizeBytes: 128 })
      .expect(201);
    expect(presign.body.file.status).toBe('PENDING');

    const completed = await request(server)
      .post(`/workspaces/${ws.id}/files/${presign.body.file.id}/complete`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(200);
    expect(completed.body.status).toBe('READY');

    // 7. Create post with attachment, comment, and vote
    const postRes = await request(server)
      .post(`/workspaces/${ws.id}/posts`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        title: 'E2E Post',
        contentMd: 'Hello **E2E**',
        categoryId: cat.id,
        attachmentIds: [completed.body.id],
      })
      .expect(201);
    expect(postRes.body.attachments).toHaveLength(1);

    const commentRes = await request(server)
      .post(`/posts/${postRes.body.id}/comments`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ body: 'Nice post!' })
      .expect(201);
    expect(commentRes.body.body).toBe('Nice post!');

    const voteRes = await request(server)
      .post(`/posts/${postRes.body.id}/votes`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ direction: 'UP' })
      .expect(200);
    expect(voteRes.body.score).toBe(1);
    expect(voteRes.body.viewerVote).toBe('UP');

    // 8. DM flow
    const dmRes = await request(server)
      .post(`/rooms/${dmRoom.id}/messages`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ type: 'TEXT', body: 'Hey Bob in DM' })
      .expect(201);
    expect(dmRes.body.body).toBe('Hey Bob in DM');

    const dmList = await request(server)
      .get(`/rooms/${dmRoom.id}/messages`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(200);
    expect(dmList.body.items[0].body).toBe('Hey Bob in DM');
  });
});
