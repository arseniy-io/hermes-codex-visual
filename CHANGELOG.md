# Changelog

## v0.15.148

- Switch between **Sessions** and **Bots** from **View**. The chat has a smaller status bar and a continuous background. Task and file panel controls stay accessible when you resize the window or swap sides.
- Keep your draft when you select a stopped local agent. The sidebar shows one loading state while the new profile opens. Activity follows the selected profile.
- With the matching Hermes core components, hiding interim comments preserves conversation context. Subagents can resume after a model switch.
- Automated checks now mute their own windows and notifications. Your sound settings stay unchanged.

В меню «Вид» появились «Сеансы» и «Боты». Строка состояния стала компактнее, а фон чата теперь единый. Кнопки панелей задач и файлов остаются доступны при изменении размера окна и смене сторон.

При выборе остановленного локального агента черновик сохраняется. Во время смены профиля список чатов показывает загрузку без промежуточного пустого экрана. «Активность» учитывает выбранный профиль.

С обновлёнными компонентами ядра Hermes скрытие промежуточных комментариев сохраняет контекст диалога. Субагенты могут продолжить работу после смены модели. Тестовые окна и уведомления работают без звука, настройки пользователя сохраняются.

[Install on Windows](README.md#install) · [Установка и обновление](README.ru.md#установка) · [SHA-256](downloads/SHA256SUMS.txt)

## v0.15.147

- Pick a model and adjust its reasoning level or speed separately in the full composer. The GPT menu follows the connected account's catalog. Saved 900k chats keep the controls of their base model.
- Keep the chosen effort when switching models. A failed catalog refresh no longer restores stale speed options when the menu closes. Gemini and Kimi selections retain their provider and model IDs.
- Hide or show a single chat tab from **View**. With multiple tabs, use **Ctrl+Alt+T** on Windows. The plugin stops measuring titles while the strip is hidden.
- Keep your place when reopening a conversation or when the Git status appears. Discard outdated history pages after rewinding a chat. A late stop status from a previous turn no longer blocks Pause.
- Load the agent code from one source directory in Git installs. The ZIP still includes the standalone agent files and the optional Hermes core components.

В полном поле ввода модель, уровень рассуждений и скорость теперь выбираются отдельно. Список GPT учитывает доступные аккаунту модели и режимы. В сохранённых чатах с контекстом 900k остаются настройки базовой модели. При сбое обновления меню больше не возвращает устаревшие скорости.

Одну вкладку можно скрыть и вернуть через меню «Вид». Для нескольких вкладок в Windows работает **Ctrl+Alt+T**. При возврате в чат и появлении статуса Git сохраняется место чтения. После отката переписки сбрасываются устаревшие страницы истории. Запоздалый статус предыдущей задачи больше не мешает поставить новую на паузу.

[Install on Windows](README.md#install) · [Установка и обновление](README.ru.md#установка) · [SHA-256](downloads/SHA256SUMS.txt)

## v0.15.141

- Add a per-profile **Interim commentary** switch under **Chat → Behavior**. Turning it off applies from the next request and shows the final text when the reply completes.
- Group Antigravity models by family, select the exact Gemini variant, and show the reasoning levels Kimi Code supports. Mark the selected model with a checkmark.
- Smooth mouse-wheel scrolling in chat and show the first reply text sooner in long conversations.
- Reuse menu styles and cut repeated Git reads when opening workspace changes or viewing file changes from earlier replies.

В настройках чата появился переключатель промежуточных комментариев для всех моделей профиля. Обновлены выбор моделей Antigravity и уровни рассуждений Kimi Code. Лента прокручивается плавнее, а первый текст ответа в длинной переписке появляется раньше. Список изменений в рабочей папке открывается с меньшим числом обращений к Git.

ZIP для Windows содержит интерфейсную и агентскую части одной версии и дополнения к ядру для поддерживаемой версии Hermes. [Установка](README.ru.md#установка) · [Контрольные суммы](downloads/SHA256SUMS.txt).

## v0.15.138

- Show sent images as square thumbnails above the prompt and preserve the transcript position as the image draft clears.
- Place message navigation on the left. Keep file diffs folded until opened, hold the card in place when expanding its file list, and preserve the reading position when returning to a chat.
- Keep model commentary in the work disclosure, including after a turn resumes from a limit. Remove repeated status text and hidden clock updates. Show time and actions below the user message.
- Update the composer, the live file-change counter, the model and effort menus, and the inline rate-limit card. The live counter covers supported Codex and Kimi edits.
- Streamline skill proposals in Activity and reduce repeated work in Activity and the sidebar. Improve project previews and the recent-chat list.

В выпуск вошли правки отправки фото, прокрутки, навигации по чату и ленты работы. Заголовок карточки правок остаётся на месте при раскрытии списка файлов. Обновлены меню модели, карточка лимита и счётчик правок для Codex и Kimi. В «Активности» понятнее объясняется польза предлагаемого навыка и виден результат принятия.

ZIP для Windows включает интерфейсную и агентскую части одной версии. [Установка](README.ru.md#установка) · [Контрольные суммы](downloads/SHA256SUMS.txt).

## v0.15.137

- Reduce repeated work during streaming, history loading and subagent status updates. Pause refreshes for Usage and the Git summary while the window is hidden.
- Refresh new skill proposals in Activity when the gateway sends a notification. Keep the stopped status and elapsed time for an interrupted separate agent process when the chat reopens.
- Align the empty-chat welcome in the main chat and project tabs. Update change cards, file previews, tooltip placement and the left corners of the workspace.
- Include the recent improvements to hover controls, tooltips, dictation and model speed settings.

В выпуск вошли оптимизации потока ответа, истории, «Активности» и фоновых обновлений. Исправлены положение заставки, карточки правок, подсказки и углы рабочей области. После повторного открытия чата видны статус и длительность остановленной работы отдельного агента.

ZIP для Windows включает интерфейсную и агентскую части одной версии. [Установка](README.ru.md#установка) · [Контрольные суммы](downloads/SHA256SUMS.txt).

## v0.15.135

- Give chat tabs equal widths, remove folder icons and keep each close button in a fixed position within its tab. Reduce repeated work when switching chats.
- Add quick archiving and a right-click chat menu. Expand additional chats within their project and improve Git summary counts and tooltips.
- Reduce repeated work during typing, streaming and history loading. Keep the visible scroll position when opening a change card.
- Show related skill proposals with their full details in Activity. Index activity history and improve the new-chat notice border.
- Include the accumulated companion features, including Usage, saved chat and subagent history, file changes, turn controls, and model speed settings. Expand Russian coverage across the interface.

Вкладки чатов теперь одной ширины и без значков папок. При переключении, вводе и подгрузке истории приложение делает меньше повторной работы. В этот выпуск также вошли быстрый архив, дополнительные чаты внутри проекта, уточнённая сводка Git, доработки «Активности», настройка скорости модели и обновления русского интерфейса.

ZIP содержит интерфейсную и агентскую части одной версии. В комплект входят дополнения ядра для поддерживаемых версий Hermes. [Инструкция по установке](README.ru.md#установка) · [Контрольные суммы ZIP](downloads/SHA256SUMS.txt)

## v0.15.89

- Use the installed workspace SVG set in both public and local builds: 138 interface icons, 28 subagent badge pairs, and 4 installer icons.
- Remove the build-time artwork switch. `--local` changes only the output path, and both modules must be byte-identical.
- Check rendered sidebar icons before refreshing README screenshots and publish the matching ZIP.
- Record the shared artwork's provenance separately from the Tabler fallback license.
- Include the parallel Russian-copy update for model-switch warnings, error titles, and displayed chat punctuation.

Публичная и локальная сборки теперь выглядят одинаково. Общий набор сохранён из рабочего Hermes; флаг локальной сборки больше не подменяет иконки. [Проверка и объяснение](docs/release-0.15.89.md).

## v0.15.87

- Update the chat timeline, inline file links, tables, audio and video controls, and new-chat layout.
- Reduce repeated work during streamed replies and release resources when previews close.
- Refresh the project list, additional-chat navigation, native worktree dialog, and settings layout.
- Translate open summary tabs and media controls when the interface language changes. Keep live subagent activity and source labels up to date.
- Restore selected-section highlighting and adapt the theme to the current Hermes error card and delegation settings.
- Combine staged and unstaged file changes. Keep server-owned queues in the order Hermes actually sends them.

Обновлены лента чата, ссылки на файлы, таблицы, медиаплееры, проекты и настройки. Исправлены подсветка разделов и перевод открытых вкладок. Снимки в README обновлены на публичной сборке. [Проверки и ограничения / verification notes](docs/release-0.15.87.md).

## v0.15.46

- Bring the current workspace and settings changes into the GitHub release.
- Round settings cards, inputs, buttons, and badges across the built-in pages. The Nous Portal gradient now follows the card outline.
- Use opaque menus, stable project search, and clearer rescan feedback. Show the session age, project, and local computer in chat previews.
- Refine chat activity, tables, file summaries, and artifact icons.

Рабочие правки и публичная сборка теперь ведутся из одних исходников. Обновлены настройки, карточки чатов, меню, поиск проектов и артефакты.

## v0.15.29

First public release of Hermes Codex Visual.

- Codex-style dark and light workspace for Hermes Desktop.
- Project chat reordering, workspace linking, and double-click tab renaming.
- Compact composer with the Hermes queue, model picker, attachments, and dictation.
- Changes, Subagents, and Sources in the workspace summary.
- Rounded file, site, and artifact cards with the native preview and download actions.
- Tabler Icons and original subagent badges. Both sets are bundled locally.
- English and Russian setup guides, screenshots, issue forms, and a reproducible build.

Первый публичный выпуск. Установка, настройки и снимки описаны в [русском README](README.ru.md).
