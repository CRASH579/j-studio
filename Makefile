STRUDEL_REV := $(shell cat strudel.rev)

.PHONY: dev setup check

dev: setup
	pnpm --dir ide tauri dev

setup:
	@for tool in git node pnpm cargo; do \
		command -v $$tool >/dev/null || { echo "Missing $$tool. See the prerequisites in README.md." >&2; exit 1; }; \
	done
	@test -e strudel || git clone --depth 1 --revision=$(STRUDEL_REV) https://codeberg.org/uzu/strudel.git strudel
	@test "$$(git -C strudel rev-parse HEAD)" = "$(STRUDEL_REV)" || \
		{ echo "Move the existing strudel/ aside and rerun make setup to get the pinned revision." >&2; exit 1; }
	@changes=$$(git -C strudel status --porcelain) && test -z "$$changes" || \
		{ echo "Keep your changes safe by moving strudel/ aside, then rerun make setup." >&2; exit 1; }
	pnpm --dir strudel install --frozen-lockfile
	@test -s strudel/doc.json || pnpm --dir strudel run jsdoc-json
	pnpm --dir ide install --frozen-lockfile

check: setup
	pnpm --dir ide test
	pnpm --dir ide build
	cd ide/src-tauri && cargo test --locked
