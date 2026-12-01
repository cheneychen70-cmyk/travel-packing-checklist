FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY data/checklist_seed.json ./data/checklist_seed.json
COPY public ./public
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
