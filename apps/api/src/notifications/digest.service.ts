import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  NotificationEmitterService,
  type NotificationPublisher,
} from '../notifications/notification-emitter.service';
import { PrismaService } from '../prisma/prisma.service';

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getZonedDateParts(date: Date, timeZone: string): ZonedDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');

  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

function zonedMidnightToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  let utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  for (let i = 0; i < 2; i++) {
    const actual = getZonedDateParts(new Date(utcMs), timeZone);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const targetAsUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
    utcMs += targetAsUtcMs - actualAsUtcMs;
  }
  return new Date(utcMs);
}

export function getPreviousDayWindow(
  referenceDate: Date,
  timeZone: string = 'UTC',
): {
  start: Date;
  end: Date;
  digestDate: string;
} {
  const todayLocal = getZonedDateParts(referenceDate, timeZone);
  const end = zonedMidnightToUtc(
    todayLocal.year,
    todayLocal.month,
    todayLocal.day,
    timeZone,
  );
  const yesterdayCal = new Date(
    Date.UTC(todayLocal.year, todayLocal.month - 1, todayLocal.day - 1),
  );
  const yYear = yesterdayCal.getUTCFullYear();
  const yMonth = yesterdayCal.getUTCMonth() + 1;
  const yDay = yesterdayCal.getUTCDate();
  const start = zonedMidnightToUtc(yYear, yMonth, yDay, timeZone);
  const digestDate = yesterdayCal.toISOString().slice(0, 10);
  return { start, end, digestDate };
}

@Injectable()
export class DigestService {
  private readonly timeZone: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(NotificationEmitterService)
    private readonly publisher: NotificationPublisher,
    @Optional() configService?: ConfigService,
  ) {
    this.timeZone = configService?.get<string>('DIGEST_TIMEZONE', 'UTC') ?? 'UTC';
  }

  async runDailyDigest(
    referenceDate: Date = new Date(),
    timeZone: string = this.timeZone,
  ): Promise<{ digestDate: string; createdCount: number }> {
    const { start, end, digestDate } = getPreviousDayWindow(
      referenceDate,
      timeZone,
    );

    const workspaces = await this.prisma.workspace.findMany({
      select: { id: true, name: true },
    });

    let createdCount = 0;

    for (const workspace of workspaces) {
      const posts = await this.prisma.post.findMany({
        where: {
          workspaceId: workspace.id,
          deletedAt: null,
          createdAt: {
            gte: start,
            lt: end,
          },
        },
        select: {
          id: true,
          title: true,
          createdAt: true,
          votes: { select: { value: true } },
        },
      });

      if (posts.length === 0) {
        continue;
      }

      const topPosts = posts
        .map((post) => ({
          id: post.id,
          title: post.title,
          createdAt: post.createdAt,
          score: post.votes.reduce((sum, v) => sum + v.value, 0),
        }))
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return b.createdAt.getTime() - a.createdAt.getTime();
        })
        .slice(0, 5)
        .map(({ id, title, score }) => ({ id, title, score }));

      const members = await this.prisma.workspaceMembership.findMany({
        where: {
          workspaceId: workspace.id,
          user: { deletedAt: null },
        },
        select: { userId: true },
      });

      for (const member of members) {
        const idempotencyKey = `DIGEST:${member.userId}:${workspace.id}:${digestDate}`;
        let created;
        try {
          created = await this.prisma.notification.create({
            data: {
              workspaceId: workspace.id,
              recipientId: member.userId,
              actorId: null,
              type: 'SYSTEM',
              entityType: 'DIGEST',
              entityId: `${workspace.id}:${digestDate}`,
              idempotencyKey,
              payload: {
                kind: 'DAILY_DIGEST',
                digestDate,
                workspaceId: workspace.id,
                workspaceName: workspace.name,
                topPosts,
              },
            },
          });
        } catch (error: unknown) {
          if (this.isUniqueConstraintError(error)) {
            continue;
          }
          throw error;
        }

        createdCount++;
        await this.publisher.emitNotification(member.userId, created);
      }
    }

    return { digestDate, createdCount };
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
