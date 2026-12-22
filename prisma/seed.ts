import { ensureSeed } from '../src/lib/bootstrap.js';
import { prisma } from '../src/lib/prisma.js';

ensureSeed()
  .then(async () => {
    console.log('Seeded demo match + demo admin/fan accounts');
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
