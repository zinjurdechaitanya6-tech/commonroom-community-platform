import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateWorkspaceDto } from './dto/create-workspace.dto';

function toSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

@Injectable()
export class WorkspacesService {
  constructor(private readonly prisma: PrismaService) {}

  async listUserWorkspaces(userId: string) {
    const memberships = await this.prisma.workspaceMembership.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: {
        role: true,
        workspace: {
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            createdAt: true,
          },
        },
      },
    });

    return memberships.map((m) => ({
      ...m.workspace,
      role: m.role,
    }));
  }

  async createWorkspace(userId: string, dto: CreateWorkspaceDto) {
    const name = dto.name.trim();
    if (name.length < 2) {
      throw new BadRequestException(
        'Workspace name must be at least 2 characters',
      );
    }

    const slug = dto.slug ? dto.slug.trim().toLowerCase() : toSlug(name);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 2) {
      throw new BadRequestException(
        'Workspace slug must be at least 2 lowercase alphanumeric/hyphen characters',
      );
    }

    const description = dto.description?.trim() || null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const workspace = await tx.workspace.create({
          data: {
            name,
            slug,
            description,
          },
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            createdAt: true,
          },
        });

        await tx.workspaceMembership.create({
          data: {
            workspaceId: workspace.id,
            userId,
            role: 'ADMIN',
          },
        });

        await tx.category.create({
          data: {
            workspaceId: workspace.id,
            name: 'General',
            slug: 'general',
            description: 'General discussions',
            position: 0,
          },
        });

        await tx.room.create({
          data: {
            workspaceId: workspace.id,
            type: 'PUBLIC_CHANNEL',
            name: 'general',
            slug: 'general',
            description: 'General chat',
          },
        });

        return {
          ...workspace,
          role: 'ADMIN' as const,
        };
      });
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictException('Workspace slug is already taken');
      }
      throw error;
    }
  }
}
