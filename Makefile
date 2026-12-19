# OpenTab — Docker convenience commands

DEV_COMPOSE     = docker compose -f docker/docker-compose.dev.yml --env-file docker/.env
PROD_COMPOSE    = docker compose -f docker-compose.yml --env-file .env

# ── Development ──────────────────────────────────────────────────────────────

.PHONY: dev dev-down dev-build dev-logs dev-ps

dev:
	$(DEV_COMPOSE) up --build

dev-down:
	$(DEV_COMPOSE) down

dev-build:
	$(DEV_COMPOSE) build

dev-logs:
	$(DEV_COMPOSE) logs -f app

dev-ps:
	$(DEV_COMPOSE) ps

# ── Production ───────────────────────────────────────────────────────────────

.PHONY: prod prod-down prod-logs prod-ps

prod:
	$(PROD_COMPOSE) up -d --wait

prod-down:
	$(PROD_COMPOSE) down

prod-logs:
	$(PROD_COMPOSE) logs -f web worker

prod-ps:
	$(PROD_COMPOSE) ps -a

# ── Database ─────────────────────────────────────────────────────────────────

.PHONY: db-migrate db-shell

db-migrate:
	$(DEV_COMPOSE) exec app pnpm --filter @opentab/db db:migrate

db-shell:
	$(DEV_COMPOSE) exec postgres psql -U $${POSTGRES_USER:-opentab} -d $${POSTGRES_DB:-opentab_dev}

# ── Cleanup ──────────────────────────────────────────────────────────────────

.PHONY: clean

clean:
	$(DEV_COMPOSE) down -v
