FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma.config.ts tsconfig.json nest-cli.json ./
COPY prisma ./prisma
COPY src ./src

RUN ./node_modules/.bin/prisma generate && npm run build

ENV NODE_ENV=production
EXPOSE 3001

CMD ["node", "dist/main.js"]
