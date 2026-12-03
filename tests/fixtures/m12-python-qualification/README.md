# M12 Python qualification staging

Test-only Debian 13 qualification staging copied byte-for-byte from issue #1020 comment 7027871467. These files stage a disposable confined Python runtime for native Linux x64 evidence; they are not a production runtime approval, host runtime, production pin, or flag change.

Usage:

```sh
sh stage.sh staging-manifest.json 99d9503571207e84089aed32d37c55ffd2fe8f5ebe9526e6b14be8defcc74e8c debian13-security-current
```
