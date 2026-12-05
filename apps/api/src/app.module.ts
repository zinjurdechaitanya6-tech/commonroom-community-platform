import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { RateLimitModule } from './common/rate-limit/rate-limit.module';
import { FilesModule } from './files/files.module';
import { ForumModule } from './forum/forum.module';
import { JobsModule } from './jobs/jobs.module';
import { ModerationModule } from './moderation/moderation.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PrismaModule } from './prisma/prisma.module';
import { SearchModule } from './search/search.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    PrismaModule,
    RateLimitModule,
    JobsModule,
    WorkspacesModule,
    AuthModule,
    ForumModule,
    ChatModule,
    SearchModule,
    NotificationsModule,
    ModerationModule,
    WebhooksModule,
    FilesModule,
  ],
})
export class AppModule {}
