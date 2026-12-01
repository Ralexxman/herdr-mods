# herdr-mods

Персональные моды и раскладки для [Herdr](https://herdr.dev).

## Состав

- `mods/machine-add-tailscale/` — диалог **Add a machine** с автоматическим списком машин из `tailscale status --json`, поддержкой `tailscale ssh` (`--via`) и `--install`, а также хостами из `~/.ssh/config`. Windows-ПК без пароля: узнаёт имя пользователя из баннера sshd, отправляет свой SSH-ключ через Taildrop и ждёт, пока вход по ключу заработает. Для машин с Tailscale SSH сам подбирает имя пользователя (поле «SSH user», запомненное, первое слово имени хоста, своё), а если политика просит подтверждение (check), открывает страницу входа в браузере и продолжает после неё.
- `mods/tailscale-host/` — диалог **Доступ к этому ПК в Tailscale** (`Share this PC in Tailscale (SSH)`): проверяет Tailscale, OpenSSH Server, Firewall и `hc`, в один клик открывает порт 22 только для подсетей Tailscale (`100.64.0.0/10`), убирает ловушку `Match Group administrators` в `sshd_config`, показывает реквизиты подключения для телефона и добавляет SSH-ключи в `~/.ssh/authorized_keys`.
- `mods/workspace-chrome-tailscale/` — клон `workspace-chrome`, в котором кнопка **Add machine** в нижней части боковой панели открывает `machine-add-tailscale`. На Windows принимает SSH-ключи, присланные через Taildrop в `Downloads` (файлы `herdr-ssh-*.pub` без метки загрузки из интернета).
- `mods/claude-limits/` — индикатор лимитов Claude Code (`~/.claude/statusline-last.json`) для строки состояния.
- `layouts/main-limits.json` — раскладка окна с `claude-limits` и `workspace-chrome-tailscale`.

## Установка на другом компьютере

Скопируйте нужные папки из `mods/` в `~/.config/herdr-app/mods/` (на Windows — `%USERPROFILE%\.config\herdr-app\mods\`), а при необходимости и `layouts/main-limits.json` в `~/.config/herdr-app/layouts/`.

### Только окно Tailscale (минимальный вариант)

1. Скопируйте `mods/machine-add-tailscale/` в `~/.config/herdr-app/mods/machine-add-tailscale/`.
2. Проверьте мод:
   ```sh
   herdr-app check ~/.config/herdr-app/mods/machine-add-tailscale
   ```
3. Открывайте через палитру команд (`ctrl-shift-p` → **Add a machine (Tailscale)**) или назначьте горячую клавишу в `keys.json` (`"mod.open:machine-add-tailscale"`).

### Полный комплект (с кнопкой в сайдбаре и панелью лимитов)

1. Скопируйте все папки из `mods/` в `~/.config/herdr-app/mods/` и `layouts/main-limits.json` в `~/.config/herdr-app/layouts/`.
2. Проверьте моды:
   ```sh
   herdr-app check ~/.config/herdr-app/mods/machine-add-tailscale
   herdr-app check ~/.config/herdr-app/mods/workspace-chrome-tailscale
   herdr-app check ~/.config/herdr-app/mods/claude-limits
   ```
3. Переключите раскладку на `main-limits` (`ctrl-shift-l`).
