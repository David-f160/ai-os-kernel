FROM node:20-alpine AS builder

WORKDIR /app

# Install dependencies first (caching layer)
COPY package.json package-lock.json ./
RUN npm install --production

# Copy source code
COPY . .

# Build the application
RUN npm run build:installer

# Production stage
FROM node:20-alpine

WORKDIR /app

# Copy built artifacts from builder
COPY --from=builder /app/installer/dist ./installer/dist
COPY --from=builder /app/output ./output
COPY --from=builder /app/configs ./configs
COPY --from=builder /app/src ./src
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/.claude ./.claude
COPY --from=builder /app/package.json ./

# Set production environment
ENV NODE_ENV=production
ENV PORT=3000

# Expose the UI port
EXPOSE 3000

# Start the AI OS Kernel server
CMD ["node", "src/core/kernel.js"]