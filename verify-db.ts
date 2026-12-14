import { prisma } from "./lib/prisma";

async function main() {
  const result = await prisma.$queryRaw`
    SELECT current_database() AS database, current_user AS username
  `;
  console.log(result);
  await prisma.$disconnect();
}

main();
