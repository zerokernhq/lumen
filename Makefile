lumen: $(wildcard src/*.blood) src/page.blood package.blood package.lock
	blood build --release -o lumen
	strip lumen

src/page.blood: $(wildcard web/*) scripts/embed.py scripts/.modules/.installed
	python3 scripts/embed.py

scripts/.modules/.installed: scripts/package.json scripts/pnpm-lock.yaml
	pnpm --dir scripts install --frozen-lockfile --ignore-scripts --modules-dir .modules
	touch $@

.PHONY: check browser
check: lumen
	blood check
	blood lint
	blood test
	python3 -B -m unittest discover -s tests/server

browser: lumen
	node --test tests/browser/*.test.cjs
