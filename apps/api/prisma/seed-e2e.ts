import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import { PrismaClient } from '../src/generated/prisma/client';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to seed E2E fixtures');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  await prisma.$connect();

  try {
    const passwordHash = await argon2.hash('password123', {
      type: argon2.argon2id,
    });

    const alice = await prisma.user.upsert({
      where: { email: 'alice@commonroom.test' },
      update: {},
      create: {
        email: 'alice@commonroom.test',
        username: 'alice_qa',
        displayName: 'Alice QA',
        passwordHash,
      },
    });

    const bob = await prisma.user.upsert({
      where: { email: 'bob@commonroom.test' },
      update: {},
      create: {
        email: 'bob@commonroom.test',
        username: 'bob_qa',
        displayName: 'Bob QA',
        passwordHash,
      },
    });

    const workspace = await prisma.workspace.upsert({
      where: { slug: 'commonroom-qa' },
      update: {},
      create: {
        name: 'Commonroom QA',
        slug: 'commonroom-qa',
        description: 'E2E verification workspace',
      },
    });

    await prisma.workspaceMembership.upsert({
      where: {
        workspaceId_userId: { workspaceId: workspace.id, userId: alice.id },
      },
      update: {},
      create: { workspaceId: workspace.id, userId: alice.id, role: 'ADMIN' },
    });

    await prisma.workspaceMembership.upsert({
      where: {
        workspaceId_userId: { workspaceId: workspace.id, userId: bob.id },
      },
      update: {},
      create: { workspaceId: workspace.id, userId: bob.id, role: 'MEMBER' },
    });

    await prisma.category.upsert({
      where: {
        workspaceId_slug: { workspaceId: workspace.id, slug: 'general' },
      },
      update: {},
      create: {
        workspaceId: workspace.id,
        name: 'General',
        slug: 'general',
        position: 0,
      },
    });

    const dmKey = [alice.id, bob.id].sort().join(':');
    const dmRoom = await prisma.room.upsert({
      where: {
        workspaceId_dmKey: { workspaceId: workspace.id, dmKey },
      },
      update: {},
      create: {
        workspaceId: workspace.id,
        type: 'DM',
        dmKey,
        participants: {
          create: [{ userId: alice.id }, { userId: bob.id }],
        },
      },
    });

    const existingMsg = await prisma.message.findFirst({
      where: { roomId: dmRoom.id },
    });
    if (!existingMsg) {
      await prisma.message.create({
        data: {
          roomId: dmRoom.id,
          authorId: bob.id,
          type: 'TEXT',
          body: 'Seeded DM hello from Bob',
        },
      });
    }

    console.log('Seeded E2E fixtures:', {
      workspaceId: workspace.id,
      dmRoomId: dmRoom.id,
    });
  } finally {
    await prisma.$disconnect();
  }
}

void main();
