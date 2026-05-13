# Minimal Node 22 image for a socket.io server.
# Targets linux/amd64 to match Cloudflare Containers runtime.
FROM --platform=linux/amd64 node:22-slim

WORKDIR /app

# Install deps with npm (already in the base image, no extra tools needed).
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY server.js ./

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
