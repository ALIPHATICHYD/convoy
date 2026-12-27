.PHONY: wasm test web demo
wasm: ## build all contract releases into artifacts/
	./scripts/build-wasm.sh
test: wasm ## unit tests, against the real compiled Wasm
	cargo test --workspace
	cargo test -p fleet-pool --features v2
	cargo test -p fleet-pool --features broken
web: ## dashboard on http://localhost:5173, reading Stellar testnet
	cd web && npm ci && npm run dev
demo: ## fresh deployment plus the full story on testnet (about 6 minutes)
	./scripts/testnet-demo.sh
