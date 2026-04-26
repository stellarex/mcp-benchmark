FROM node:20-alpine

WORKDIR /app

# Install dependencies first (layer-cached unless package.json changes)
# Build context must be the project root (see docker-compose.yml)
COPY server/package.json ./
RUN npm install --omit=dev

# Copy application source
COPY server/src/ ./src/

# Copy seed data so seed.js can find it at ../../data/questions.json
COPY data/ ./data/

EXPOSE 3000

CMD ["node", "src/server.js"]
