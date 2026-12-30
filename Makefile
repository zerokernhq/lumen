lumen: $(wildcard src/*.blood) src/page.blood package.blood package.lock
	blood build --release -o lumen
	strip lumen

src/page.blood: src/index.html src/icons.svg $(wildcard src/*.js src/*.css) embed.py
	python3 embed.py

.PHONY: check browser
check: lumen
	blood check
	blood lint
	blood test
	python3 -B -m unittest

browser: lumen
	node --test *.test.cjs
