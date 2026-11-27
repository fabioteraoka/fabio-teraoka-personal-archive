# Multi-stage Dockerfile para Cloud Run (Fábio Teraoka Personal Archive)
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .
RUN npm run build

FROM node:22-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/migrations ./migrations

RUN chown -R node:node /app
USER node

EXPOSE 8080

CMD ["node", "dist/server.js"]
