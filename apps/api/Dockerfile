FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages ./packages
RUN npm ci --workspace apps/api --include-workspace-root
COPY apps/api apps/api
RUN cd apps/api && npx prisma generate && npx nest build
WORKDIR /app/apps/api
ENV NODE_ENV=production
# apply migrations, seed (idempotent upserts), then start
CMD ["sh", "-c", "npx prisma migrate deploy && npx ts-node prisma/seed.ts && node dist/main"]
