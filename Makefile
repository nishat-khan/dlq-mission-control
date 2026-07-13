COMPOSE := docker compose -f deploy/compose/docker-compose.yml
KIND_CLUSTER := dlq-mission-control

.PHONY: up down logs ps build test e2e typecheck lint \
        kill-worker revive-worker psql \
        k8s-up k8s-down k8s-status

## --- local dev (docker compose) -------------------------------------------

up: ## build and start the full stack (UI on :3000, API on :4000)
	$(COMPOSE) up -d --build

down:
	$(COMPOSE) down -v

logs:
	$(COMPOSE) logs -f --tail=50

ps:
	$(COMPOSE) ps

build:
	$(COMPOSE) build

## --- demo helpers ----------------------------------------------------------

kill-worker: ## crash the worker mid-redrive (durability demo, step 1)
	docker kill dlq-worker

revive-worker: ## bring the worker back (durability demo, step 2)
	docker start dlq-worker

psql:
	docker exec -it dlq-postgres psql -U dlq -d dlqmc

## --- quality gates ----------------------------------------------------------

typecheck:
	pnpm typecheck

lint:
	pnpm lint

test:
	pnpm test

e2e: ## end-to-end crash-resume test against a fresh compose stack
	pnpm e2e

## --- kubernetes (kind) ------------------------------------------------------

k8s-up: ## create a kind cluster, build+load images, deploy via kustomize
	kind get clusters | grep -q $(KIND_CLUSTER) || kind create cluster --name $(KIND_CLUSTER)
	docker build --target api        -t dlq/api:local .
	docker build --target worker     -t dlq/worker:local .
	docker build --target demo       -t dlq/demo:local .
	docker build --target web        -t dlq/web:local .
	docker build --target summarizer -t dlq/summarizer:local .
	kind load docker-image --name $(KIND_CLUSTER) dlq/api:local dlq/worker:local dlq/demo:local dlq/web:local dlq/summarizer:local
	kubectl apply -k deploy/k8s/local
	@echo ""
	@echo "Waiting for pods..."
	kubectl -n dlq wait --for=condition=Ready pods --all --timeout=180s || kubectl -n dlq get pods
	@echo ""
	@echo "Port-forward to use the app:"
	@echo "  kubectl -n dlq port-forward svc/web 3000:3000 &"
	@echo "  kubectl -n dlq port-forward svc/api 4000:4000 &"

k8s-status:
	kubectl -n dlq get pods,svc

k8s-down:
	kind delete cluster --name $(KIND_CLUSTER)
