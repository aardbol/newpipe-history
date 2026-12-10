# NewPipe History Explorer — local entry points
#
# Each target wraps a command you can also run by hand. CI runs the same steps in
# the same order (.github/workflows/build.yml); `make ci` repeats them here.
#
# Knobs (all optional):
#   PORT=8000                      port for the two serve targets
#   DB=/tmp/fixture.db             database under test: a newpipe.db, or a NewPipe
#                                  export .zip (its newpipe.db is unpacked to /tmp)
#   URL=https://aardbol.github.io/newpipe-history/   for `make live` (trailing /)
#
# Examples:
#   make serve                             # build site/, serve it at http://127.0.0.1:8000/
#   make test DB=NewPipeData-....zip       # run everything against a real export
#   make serve-subpath                     # reproduce the Pages base path /newpipe-history/
#   make build && make site-test           # restage after an edit, then check the output

SHELL        := /bin/sh
PORT         ?= 8000
FIXTURE      ?= /tmp/fixture.db
DB           ?= $(FIXTURE)
URL          ?= https://aardbol.github.io/newpipe-history/

SITE         := site
VENDOR       := vendor/sql-wasm.js vendor/sql-wasm.wasm vendor/fflate.js

# core.test.js reads a database, while browser-sim.js also accepts an export zip.
# Passing DB=something.zip therefore still runs every suite, against this file.
ZIP_DB       := $(filter %.zip,$(DB))
ifneq ($(ZIP_DB),)
CORE_DB      := /tmp/$(basename $(notdir $(ZIP_DB))).db
$(CORE_DB): $(ZIP_DB)
	python3 -c 'import sys, zipfile; open(sys.argv[2], "wb").write(zipfile.ZipFile(sys.argv[1]).read("newpipe.db"))' $< $@
	@echo 'unpacked newpipe.db from $< -> $@'
else
CORE_DB      := $(DB)
endif

.DEFAULT_GOAL := help
# A failed recipe must not leave a half-written target that make then treats as
# up to date (a truncated /tmp/<zip>.db used to satisfy the next `make extract`).
.DELETE_ON_ERROR:
.PHONY: help vendor refresh build serve serve-subpath test fixture extract core site-test \
        sim ci live clean distclean

help: ## list these targets
	@printf 'usage: make [target]   (PORT, DB and URL are overridable)\n\n'
	@awk -F':[^#]*## ' '/^[A-Za-z0-9_.-]+:[^#]*## / {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

## — inputs ------------------------------------------------------------------

vendor: $(VENDOR) ## fetch vendor libs if missing, verifying sha256

$(VENDOR):
	@./fetch-vendor.sh

refresh: ## re-download and re-verify vendor libs even when present
	@rm -f $(VENDOR)
	@./fetch-vendor.sh

## — build and serve ---------------------------------------------------------

# build.py wipes site/ and restages it, so this always runs: copying seven files
# takes milliseconds, and an unconditional stage removes any stale-output failure.
# It also means two builds at once collide in site/ -- do not run make in parallel.
build: $(VENDOR) ## stage site/ from index.html + src/ + vendor/
	python3 build.py

serve: build ## serve site/ at http://127.0.0.1:8000/ (PORT= overrides)
	@echo 'serving $(SITE)/ at http://127.0.0.1:$(PORT)/  (ctrl-c to stop)'
	@python3 -m http.server $(PORT) --bind 127.0.0.1 -d $(SITE)

# Pages serves this repo under /newpipe-history/. Absolute asset paths look fine on
# `make serve` and 404 there, so this reproduces the real base with a symlink in /tmp.
serve-subpath: build ## same under /newpipe-history/, as Pages serves it
	@mkdir -p /tmp/nph-pages && ln -sfn "$(CURDIR)/$(SITE)" /tmp/nph-pages/newpipe-history
	@echo 'serving at http://127.0.0.1:$(PORT)/newpipe-history/  (ctrl-c to stop)'
	@cd /tmp/nph-pages && python3 -m http.server $(PORT) --bind 127.0.0.1

live: ## print status and cache headers for URL and each staged asset
	@for p in "" src/core.js src/app.js src/style.css vendor/sql-wasm.js vendor/sql-wasm.wasm vendor/fflate.js; do \
		printf '  %-26s' "$${p:-index.html}"; \
		curl -sSI "$(URL)$$p" | tr -d '\r' \
			| awk 'NR==1 {printf " %s", $$2} tolower($$1) ~ /^content-type:|^cache-control:/ {printf "  %s", $$0} END {print ""}'; \
	done

## — tests -------------------------------------------------------------------

test: build fixture $(CORE_DB) ## run every suite against DB (/tmp/fixture.db)
	node test/core.test.js $(CORE_DB)
	node test/site.test.js
	node test/browser-sim.js $(DB)

fixture: $(VENDOR) $(FIXTURE) ## generate the synthetic db (no personal data)

$(FIXTURE): test/make-fixture.js
	node test/make-fixture.js $@

extract: $(CORE_DB) ## write the newpipe.db inside DB=export.zip to /tmp
	@echo 'database: $(CORE_DB)'

core: build $(CORE_DB) ## core logic + export roundtrip against DB
	node test/core.test.js $(CORE_DB)

site-test: build ## static checks on the staged site
	node test/site.test.js

sim: build $(DB) ## run the staged page's scripts in a VM against DB
	node test/browser-sim.js $(DB)

ci: vendor ## the build job, step by step, with the synthetic fixture
	python3 build.py
	node test/make-fixture.js $(FIXTURE)
	node test/core.test.js $(FIXTURE)
	node test/site.test.js
	node test/browser-sim.js $(FIXTURE)

## — cleanup -----------------------------------------------------------------

clean: ## remove site/ and the generated /tmp databases
	rm -rf $(SITE) /tmp/nph-pages
	rm -f $(FIXTURE)
ifneq ($(ZIP_DB),)
	rm -f $(CORE_DB)
endif

distclean: clean ## also remove vendor/ (refetching needs network)
	rm -rf vendor
