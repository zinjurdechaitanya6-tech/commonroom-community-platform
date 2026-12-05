import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { CreateTagDto } from './dto/create-tag.dto';
import { UpdateTagDto } from './dto/update-tag.dto';

@Injectable()
export class TaxonomyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
  ) {}

  async listCategories(workspaceId: string, userId: string) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    return this.prisma.category.findMany({
      where: { workspaceId },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        workspaceId: true,
        name: true,
        slug: true,
        description: true,
        position: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async listTags(workspaceId: string, userId: string) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    return this.prisma.tag.findMany({
      where: { workspaceId },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        slug: true,
        createdAt: true,
      },
    });
  }

  async createTag(workspaceId: string, userId: string, dto: CreateTagDto) {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      userId,
    );
    this.membershipService.assertModerator(membership.role);

    try {
      return await this.prisma.tag.create({
        data: {
          workspaceId,
          name: dto.name,
          slug: dto.slug,
        },
        select: {
          id: true,
          workspaceId: true,
          name: true,
          slug: true,
          createdAt: true,
        },
      });
    } catch (error: unknown) {
      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Tag slug already exists in this workspace',
        );
      }
      throw error;
    }
  }

  async updateTag(
    workspaceId: string,
    tagId: string,
    userId: string,
    dto: UpdateTagDto,
  ) {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      userId,
    );
    this.membershipService.assertModerator(membership.role);

    const existing = await this.prisma.tag.findFirst({
      where: { id: tagId, workspaceId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Tag not found');
    }

    try {
      return await this.prisma.tag.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        },
        select: {
          id: true,
          workspaceId: true,
          name: true,
          slug: true,
          createdAt: true,
        },
      });
    } catch (error: unknown) {
      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Tag slug already exists in this workspace',
        );
      }
      throw error;
    }
  }

  async deleteTag(
    workspaceId: string,
    tagId: string,
    userId: string,
  ): Promise<{ deleted: true; id: string }> {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      userId,
    );
    this.membershipService.assertModerator(membership.role);

    const existing = await this.prisma.tag.findFirst({
      where: { id: tagId, workspaceId },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Tag not found');
    }

    await this.prisma.tag.delete({
      where: { id: existing.id },
    });

    return { deleted: true, id: existing.id };
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
