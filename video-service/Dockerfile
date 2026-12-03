# Loafboard video service: yt-dlp + ffmpeg + a tiny Node server. linux/amd64.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 curl ca-certificates \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pipeline.mjs extract.mjs draft.mjs server.mjs ./
ENV PORT=4000
EXPOSE 4000
USER node
CMD ["node", "server.mjs"]
