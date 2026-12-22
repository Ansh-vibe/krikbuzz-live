import bcrypt from 'bcryptjs';
import { prisma } from './prisma.js';
import { env } from './env.js';
import { HOME_TEAM, AWAY_TEAM } from './teams.js';

/** Idempotent seed: demo match + documented demo admin/fan accounts. */
export async function ensureSeed(): Promise<void> {
  await prisma.match.upsert({
    where: { id: 'demo' },
    update: {},
    create: {
      id: 'demo',
      name: `${HOME_TEAM} vs ${AWAY_TEAM} — Live Demo T20`,
      homeTeam: HOME_TEAM,
      awayTeam: AWAY_TEAM,
      status: 'live',
      innings: 1,
      cycle: 1,
    },
  });
  const users = [
    { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: 'Match Admin', role: 'admin' },
    { email: env.FAN_EMAIL, password: env.FAN_PASSWORD, name: 'Demo Fan', role: 'fan' },
  ];
  for (const u of users) {
    const existing = await prisma.user.findUnique({ where: { email: u.email } });
    if (!existing) {
      await prisma.user.create({
        data: { email: u.email, name: u.name, role: u.role, passwordHash: await bcrypt.hash(u.password, 10) },
      });
    }
  }
}
