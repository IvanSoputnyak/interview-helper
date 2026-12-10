# Interview Helper — common tasks (macOS + Node)
# Run `make` or `make help` for targets.

.DEFAULT_GOAL := help

NPM     ?= npm
NODE    ?= node
SWIFT   ?= swift
SWIFT_PKG := macos-native
APP_NAME := InterviewHelperMac

.PHONY: all help install test start dev contract mac-native mac-app mac-app-debug mac-icon desktop-icon swift-build clean distclean env

# Local setup + builds: env file, deps, Swift debug build (does not launch the GUI app).
all: env install swift-build
	@echo "make all: done — run \`make test\` for tests. To run the real .app (Screen Recording goes to InterviewHelperMac, not Cursor): \`make mac-app-debug\`."

help:
	@echo "Interview Helper — Makefile targets"
	@echo ""
	@echo "  make all           env + install + swift-build"
	@echo "  make install       Install Node dependencies (npm install)"
	@echo "  make env           Copy .env.example to .env if .env is missing"
	@echo "  make test          Run Node API + Swift unit tests"
	@echo "  make start         Run the server and print the phone address (h.local)"
	@echo "  make dev           Run backend with nodemon reload"
	@echo "  make contract      Regenerate Swift prompts/schema from shared/analysis-contract.json"
	@echo "  make mac-native    swift run (fast; Screen Recording may attach to Cursor/Terminal — avoid if you want app-only permission)"
	@echo "  make mac-app       Release .app + open (InterviewHelperMac in Privacy settings)"
	@echo "  make mac-app-debug Debug .app + open (same; use Run and Debug in Cursor + CodeLLDB to debug that binary)"
	@echo "  make desktop-icon  Put \"Start Interview Helper\" on the Desktop: starts the server and opens the app"
	@echo "  make swift-build   Debug-build the Swift package"
	@echo "  make mac-icon      Rebuild AppIcon.icns from macos-native/Resources/AppIcon-1024.png"
	@echo "  make clean         Remove dist/ and Swift build output"
	@echo "  make distclean     clean + remove node_modules/"
	@echo ""

install:
	$(NPM) install

env:
	@test -f .env || cp .env.example .env
	@echo ".env ready (set OPENAI_API_KEY)"

test:
	$(NPM) test

start:
	$(NPM) start

dev:
	$(NPM) run dev

contract:
	$(NPM) run -s contract

mac-native:
	$(NPM) run mac:native

mac-app:
	bash scripts/assemble-mac-app.sh release
	open "$(CURDIR)/dist/$(APP_NAME).app"

mac-app-debug:
	bash scripts/assemble-mac-app.sh debug
	open "$(CURDIR)/dist/$(APP_NAME).app"

desktop-icon:
	bash scripts/build-desktop-launcher.sh

mac-icon:
	bash scripts/build-mac-icon.sh "$(CURDIR)/macos-native/Resources/AppIcon.icns"

swift-build:
	$(SWIFT) build --package-path $(SWIFT_PKG)

clean:
	rm -rf dist "$(SWIFT_PKG)/.build" "$(HOME)/Library/Caches/InterviewHelper/swift-test"

distclean: clean
	rm -rf node_modules
