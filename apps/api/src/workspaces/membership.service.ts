import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { WorkspaceRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface MembershipRecord {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
}

@Injectable()
export class MembershipService {
  constructor(private readonly prisma: PrismaService) {}

  async getMembership(
    workspaceId: string,
    userId: string,
  ): Promise<MembershipRecord | null> {
    return this.prisma.workspaceMembership.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId },
      },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        role: true,
      },
    });
  }

  /**
   * Used for workspace-scoped routes (/workspaces/:workspaceId/...)
   * where the caller explicitly targets a workspaceId.
   */
  async requireWorkspaceMember(
    workspaceId: string,
    userId: string,
  ): Promise<MembershipRecord> {
    const membership = await this.getMembership(workspaceId, userId);
    if (!membership) {
      throw new ForbiddenException('Workspace membership required');
    }
    return membership;
  }

  /**
   * Used for resource-by-id routes (/posts/:id, /comments/:id)
   * to avoid revealing the existence of records in other workspaces.
   */
  async requireResourceMember(
    workspaceId: string,
    userId: string,
    notFoundMessage: string,
  ): Promise<MembershipRecord> {
    const membership = await this.getMembership(workspaceId, userId);
    if (!membership) {
      throw new NotFoundException(notFoundMessage);
    }
    return membership;
  }

  isModerator(role: WorkspaceRole): boolean {
    return role === 'ADMIN' || role === 'MOD';
  }

  assertAuthorOrModerator(
    authorId: string | null,
    userId: string,
    role: WorkspaceRole,
  ): void {
    if (authorId !== userId && !this.isModerator(role)) {
      throw new ForbiddenException(
        'Only the author or a workspace moderator may perform this action',
      );
    }
  }

  assertModerator(role: WorkspaceRole): void {
    if (!this.isModerator(role)) {
      throw new ForbiddenException(
        'Workspace ADMIN or MOD role required for this action',
      );
    }
  }
}
