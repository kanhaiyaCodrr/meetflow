# Docker Deployment Guide

## Overview

MeetFlow can be deployed using Docker and Docker Compose. This guide covers both development and production deployments.

## Prerequisites

- Docker 20.10 or higher
- Docker Compose 2.0 or higher
- At least 2GB RAM available for containers

## Development Deployment

The existing `docker-compose.yml` is for local development only - it runs MySQL while the API and client are started with `npm run dev`.

### Start Development Database

```bash
docker compose up -d db
```

Set the `DATABASE_URL` in `server/.env`:
```
DATABASE_URL="mysql://meetnow:meetnow_dev_pw@127.0.0.1:3306/meetnow_dev"
```

Then start the services normally:
```bash
cd server && npm run dev
cd client && npm run dev
```

## Production Deployment

### Step 1: Prepare Environment Variables

Create a `.env` file in the project root (or pass variables to docker-compose):

```bash
# Copy the example
cp docs/PRODUCTION_ENV_EXAMPLE.txt .env

# Edit with your values
nano .env
```

Required variables:
- `DBA_PASSWORD` - MySQL root password
- `DB_PASSWORD` - MySQL user password
- `JWT_SECRET` - Generate with `openssl rand -hex 32`
- `CLIENT_URL` - Frontend URL (e.g., https://meetflow.yourdomain.com)
- `PUBLIC_APP_URL` - Same as CLIENT_URL or with subfolder path

### Step 2: Build and Start Services

```bash
# Build and start all services
docker compose -f docker-compose.prod.yml up -d --build

# View logs
docker compose -f docker-compose.prod.yml logs -f

# Check service status
docker compose -f docker-compose.prod.yml ps
```

### Step 3: Run Database Migrations

```bash
# Enter the backend container
docker compose -f docker-compose.prod.yml exec backend sh

# Run migrations
npx prisma migrate deploy

# Exit
exit
```

### Step 4: Verify Deployment

Check health endpoints:
```bash
# Frontend health
curl http://localhost/health

# Backend health
curl http://localhost:4000/health

# Detailed backend health (includes DB)
curl http://localhost:4000/health/detailed
```

## Service Architecture

```
┌─────────────┐
│   Nginx     │ (Port 80)
│  (Frontend) │
└──────┬──────┘
       │
       ↓
┌─────────────┐
│   Express   │ (Port 4000)
│   (Backend) │
└──────┬──────┘
       │
       ↓
┌─────────────┐
│   MySQL 8   │ (Port 3306)
│  (Database) │
└─────────────┘
```

## Container Details

### Backend Container

- **Image**: Built from `server/Dockerfile`
- **Base**: `node:20-alpine`
- **Port**: 4000
- **Health Check**: `/health` endpoint
- **User**: Non-root nodejs user (UID 1001)

### Frontend Container

- **Image**: Built from `client/Dockerfile`
- **Base**: `nginx:alpine`
- **Port**: 80
- **Health Check**: `/health` endpoint
- **Static Files**: Served with gzip and cache headers

### Database Container

- **Image**: `mysql:8.4`
- **Port**: 3306 (internal only)
- **Volume**: `mysql-prod-data` for persistence
- **Character Set**: utf8mb4 (supports emoji)

## Common Operations

### View Logs

```bash
# All services
docker compose -f docker-compose.prod.yml logs -f

# Specific service
docker compose -f docker-compose.prod.yml logs -f backend
docker compose -f docker-compose.prod.yml logs -f frontend
docker compose -f docker-compose.prod.yml logs -f db
```

### Restart Services

```bash
# Restart all
docker compose -f docker-compose.prod.yml restart

# Restart specific service
docker compose -f docker-compose.prod.yml restart backend
```

### Stop Services

```bash
docker compose -f docker-compose.prod.yml down
```

### Update Application

```bash
# Pull latest code
git pull

# Rebuild and restart
docker compose -f docker-compose.prod.yml up -d --build

# Run migrations if needed
docker compose -f docker-compose.prod.yml exec backend npx prisma migrate deploy
```

### Database Backup

```bash
# Backup
docker compose -f docker-compose.prod.yml exec db mysqldump -u root -p${DBA_PASSWORD} meetflow_prod > backup.sql

# Restore
docker compose -f docker-compose.prod.yml exec -T db mysql -u root -p${DBA_PASSWORD} meetflow_prod < backup.sql
```

## Volume Management

### List Volumes

```bash
docker volume ls
```

### Backup Volume

```bash
docker run --rm -v mysql-prod-data:/data -v $(pwd):/backup alpine tar czf /backup/mysql-backup.tar.gz /data
```

### Restore Volume

```bash
docker run --rm -v mysql-prod-data:/data -v $(pwd):/backup alpine tar xzf /backup/mysql-backup.tar.gz -C /
```

## Troubleshooting

### Container Won't Start

```bash
# Check logs
docker compose -f docker-compose.prod.yml logs backend

# Check container status
docker compose -f docker-compose.prod.yml ps
```

### Database Connection Issues

1. Verify database is healthy:
```bash
docker compose -f docker-compose.prod.yml exec db mysqladmin ping -h localhost -u root -p${DBA_PASSWORD}
```

2. Check backend can reach database:
```bash
docker compose -f docker-compose.prod.yml exec backend sh
nc -zv db 3306
```

### Permission Issues

The containers run as non-root users. If you encounter permission issues with volumes:

```bash
# Fix volume ownership
docker compose -f docker-compose.prod.yml down
docker volume rm mysql-prod-data
docker compose -f docker-compose.prod.yml up -d
```

### Health Check Failures

If health checks fail, check:
1. Service is actually running
2. Ports are not conflicting
3. Environment variables are correct
4. Database migrations are applied

## Production Considerations

### SSL/TLS

For production, use a reverse proxy (nginx, Traefik, Caddy) with SSL:

```nginx
server {
    listen 443 ssl http2;
    server_name meetflow.yourdomain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://localhost:80;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location /api {
        proxy_pass http://localhost:4000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

### Resource Limits

Add resource limits to `docker-compose.prod.yml`:

```yaml
services:
  backend:
    deploy:
      resources:
        limits:
          cpus: '1.0'
          memory: 1G
        reservations:
          cpus: '0.5'
          memory: 512M
```

### Monitoring

Consider adding:
- Prometheus metrics exporter
- Log aggregation (ELK, Loki)
- Container monitoring (Portainer, cAdvisor)

### Security

1. Use secrets management (Docker Secrets, Vault)
2. Regular security updates: `docker compose pull`
3. Network isolation (custom networks)
4. Regular backups of database volume

## Scaling

For horizontal scaling:

1. Use external MySQL (managed database service)
2. Add load balancer for multiple backend instances
3. Use Redis for session storage (if needed)
4. Configure TURN servers for WebRTC

## Cleanup

```bash
# Stop and remove containers
docker compose -f docker-compose.prod.yml down

# Remove volumes (WARNING: deletes data)
docker compose -f docker-compose.prod.yml down -v

# Remove images
docker compose -f docker-compose.prod.yml down --rmi all
```
