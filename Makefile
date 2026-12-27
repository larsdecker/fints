default: build lint test

.PHONY: node_modules
node_modules:
	yarn install

.PHONY: build
build: node_modules
	yarn build

.PHONY: lint
lint: node_modules
	yarn lint

.PHONY: test
test: node_modules
	yarn test

.PHONY: docs
docs: node_modules
	yarn workspace fints-lib docs

.PHONY: clean
clean:
	yarn run clean
