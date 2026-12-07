# Always-on worker image:  docker build -t smash-worker . && docker run -d --restart=always --env-file worker.env smash-worker
# Run the web app from the same image with: docker run ... smash-worker npm run start
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate
ENV NODE_ENV=production
STOPSIGNAL SIGTERM
# The worker needs DATABASE_URL (and SECRETS_KEY for supplier credentials). Apply migrations separately: npx prisma migrate deploy
CMD ["npm", "run", "worker"]
