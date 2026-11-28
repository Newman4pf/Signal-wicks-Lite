# For always-on hosting (Railway, Render, Fly.io, any VPS): runs the bot non-stop.
FROM node:20-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npx playwright install --with-deps chromium
COPY . .
CMD ["node", "bot.js"]
