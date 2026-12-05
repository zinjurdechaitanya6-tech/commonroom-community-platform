import { forwardRef, Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MembershipService } from './membership.service';
import { WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Global()
@Module({
  imports: [forwardRef(() => AuthModule)],
  controllers: [WorkspacesController],
  providers: [MembershipService, WorkspacesService],
  exports: [MembershipService, WorkspacesService],
})
export class WorkspacesModule {}
