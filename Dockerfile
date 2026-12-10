FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY index.ts ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist

EXPOSE 8000

# Single Node.js process keeps in-memory session_id state shared
# Pass runtime variables via: docker run --env-file .env ... or docker compose up
CMD ["node", "dist/index.js"]
