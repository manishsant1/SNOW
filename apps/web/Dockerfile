# Web image (static build served by nginx, which proxies /api to the API container).
# Build context is the repository root:  docker build -f apps/web/Dockerfile .
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN npm ci --workspace apps/web --include-workspace-root --ignore-scripts
COPY apps/web apps/web
RUN cd apps/web && npx vite build

FROM nginx:alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
