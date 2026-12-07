# Changelog

## [1.2.0](https://github.com/joberthel/bambu-sprout/compare/v1.1.0...v1.2.0) (2026-12-07)


### Features

* **api,web:** add configurable PWA web push notifications ([#7](https://github.com/joberthel/bambu-sprout/issues/7)) ([55b5429](https://github.com/joberthel/bambu-sprout/commit/55b54291246bbd4109cb4735f46e4baaee4c2424))

## [1.1.0](https://github.com/joberthel/bambu-sprout/compare/v1.0.1...v1.1.0) (2026-12-07)


### Features

* **api,web:** add 3MF thumbnails and media pagination in file browser ([067e22d](https://github.com/joberthel/bambu-sprout/commit/067e22dd7f24d9546c8ac6ee306e869872067d82))
* **api:** add sliced print file upload for FTPS and port-6000 storage ([ba257c3](https://github.com/joberthel/bambu-sprout/commit/ba257c3a5cc39ce67263d3c3a051de475591f91b))
* **api:** add slicer gateway endpoints, AMS filament matching, and mock slicer ([9602bc8](https://github.com/joberthel/bambu-sprout/commit/9602bc827285b95600848f7dfe4c079b63c2cfca))
* **camera:** low-latency live view via go2rtc MSE websocket ([8335552](https://github.com/joberthel/bambu-sprout/commit/8335552e1465227f829551c62a0efe72baa92fcd))
* **slicer,web:** add guided 3-step slicer with 3D build plate preview and multi-object arrange ([b49fe31](https://github.com/joberthel/bambu-sprout/commit/b49fe31992b1a841ae718e21d825d433b189272f))
* **slicer:** add headless Bambu Studio CLI slicer service and profile resolver ([92d75fc](https://github.com/joberthel/bambu-sprout/commit/92d75fcbf12ee7dfb56080bd368fa3038241aed2))
* **web:** add Bambu Studio slicer drawer with 3D G-code layer preview ([a85d789](https://github.com/joberthel/bambu-sprout/commit/a85d78975400cb52e97cbe38df8652f0cb7b1434))
* **web:** add upload drawer and optional print start in FileBrowser ([2b2f3ee](https://github.com/joberthel/bambu-sprout/commit/2b2f3ee72e09a00e082874d4522c08741bf225ad))
* **web:** extract shared PrintLaunchPanel for print start options ([6caebdb](https://github.com/joberthel/bambu-sprout/commit/6caebdb02189c2904bbaad419e095ba499494194))
* **web:** restructure app shell into intent-based views with mobile-first controls ([e0d9db2](https://github.com/joberthel/bambu-sprout/commit/e0d9db202a5a09da2a0d12240b7bbd7697465a11))


### Bug Fixes

* **api:** paginate tunnel LIST_INFO frames, validate magic, and use Internal Storage wording ([3d844e2](https://github.com/joberthel/bambu-sprout/commit/3d844e2537aaf5211fa446fdf03255705a6aee95))
* **web:** use Internal Storage wording in FileBrowser ([382951c](https://github.com/joberthel/bambu-sprout/commit/382951cad7cd100185fca9abaaca5d7f5de51cba))


### Code Refactoring

* **web:** migrate app shell, telemetry cards, and HMS banner to shadcn-vue ([9515af7](https://github.com/joberthel/bambu-sprout/commit/9515af79b68f127f504367ba41ac9ff43442bae6))
* **web:** migrate camera feed and AMS status to shadcn-vue ([59b7811](https://github.com/joberthel/bambu-sprout/commit/59b78117b3ac5b44729b276a7541ef16fb7e56b1))
* **web:** migrate file browser and upload drawer to shadcn-vue ([26429f7](https://github.com/joberthel/bambu-sprout/commit/26429f75f2d14d629b45598b8b52c05d831c4a4f))
* **web:** migrate printer controls and advanced drawer to shadcn-vue ([b966d6c](https://github.com/joberthel/bambu-sprout/commit/b966d6c59e5d78ea0fc8c8ed09492f03ae7380df))
* **web:** migrate slicer drawer and 3D G-code preview to shadcn-vue ([7a2aef6](https://github.com/joberthel/bambu-sprout/commit/7a2aef64b5871e4d7c59f8e0ccab93cc610b09a8))
* **web:** remove legacy custom UI primitives and overlay composable ([1a1b6bb](https://github.com/joberthel/bambu-sprout/commit/1a1b6bba9a0f67288873974aa73eb9d2b1e78c9c))

## [1.0.1](https://github.com/joberthel/bambu-sprout/compare/v1.0.0...v1.0.1) (2026-12-06)


### Bug Fixes

* **web:** recover from expired Cloudflare Access session ([7ad2a29](https://github.com/joberthel/bambu-sprout/commit/7ad2a29011b475ab6f581a15cc05dcee0ab5ac85))

## 1.0.0 (2026-12-06)


### Features

* **api:** add BAMBU_MOCK simulator and BAMBU_READ_ONLY guard ([d6593cb](https://github.com/joberthel/bambu-sprout/commit/d6593cba20ace0b66505cf87fcd84fe25e2acfa4))
* **api:** add bounded temperature, fan, jog, and home endpoints ([732882b](https://github.com/joberthel/bambu-sprout/commit/732882bc92fe0243ffcf9c694f0ce5a846592f5b))
* **api:** add Fastify gateway, MQTT bridge, FTPS client, and HMS mapping ([234e456](https://github.com/joberthel/bambu-sprout/commit/234e456f0d76ff1d14056e40c9892af70ea34064))
* **api:** add P2S storage telemetry, port-6000 internal tunnel, and unified storage ([0b6b978](https://github.com/joberthel/bambu-sprout/commit/0b6b9783a73ffe743307c7701242e1a9af6494de))
* **api:** expand HMS catalog with Wiki URLs and mock alert toggle ([c26b91c](https://github.com/joberthel/bambu-sprout/commit/c26b91cebaba5c661d4c25e8dd59b7cf5604bef4))
* **api:** harden camera stream proxy and add snapshot endpoint ([e02fbdc](https://github.com/joberthel/bambu-sprout/commit/e02fbdc70e6f11575dd593885d4319328d2814ce))
* **api:** parse P2S AMS 2 Pro telemetry and external spool ([e510099](https://github.com/joberthel/bambu-sprout/commit/e5100990af3ac1ecfe503b655e57273175f7ec1f))
* **api:** parse P2S telemetry fields, stage labels, and WS heartbeat ([e5affca](https://github.com/joberthel/bambu-sprout/commit/e5affca6b3185dfde9f33de762eeb57332cfa7fe))
* **api:** return 503 for printer commands when disconnected ([a36eba9](https://github.com/joberthel/bambu-sprout/commit/a36eba9b23b3504040961e2224c3556e80bbabf2))
* **api:** serialize P2S FTPS, add remote print start and timelapse stream ([535deed](https://github.com/joberthel/bambu-sprout/commit/535deed63ac0e93d76bc38db3f52c1d022df3fbf))
* **web:** add collapsible HmsBanner alert component ([e730a48](https://github.com/joberthel/bambu-sprout/commit/e730a4837ce80c1a290e3c7faffc591a632b14ed))
* **web:** add interactive ControlDrawer with jog-dial, temp presets, and fan sliders ([99d1b70](https://github.com/joberthel/bambu-sprout/commit/99d1b7076475399547590fd2db2fe2bd69016498))
* **web:** add PWA icons, manifest hardening, safe areas, and offline banner ([762a931](https://github.com/joberthel/bambu-sprout/commit/762a9311394c49ab42ab9d4d63eeb10d60fbb220))
* **web:** add resilient WS reconnect and P2S telemetry dashboard ([69da89f](https://github.com/joberthel/bambu-sprout/commit/69da89fd876d7382bdd9db25b786191b61e957ad))
* **web:** add ui primitives and safe mobile print job controls ([4f53ed9](https://github.com/joberthel/bambu-sprout/commit/4f53ed9d3cd26197efa537c269bf2187ce2a7ed8))
* **web:** add Vue 3 PWA dashboard and printer controls ([4a1d7ab](https://github.com/joberthel/bambu-sprout/commit/4a1d7abbe0a7a4b6d7d1e6ce5cceb4885d914452))
* **web:** support P2S internal memory and USB storage in FileBrowser ([4bf327c](https://github.com/joberthel/bambu-sprout/commit/4bf327c6256cf7086476f0840ea46ebf58d59fbf))
* **web:** upgrade AmsStatus for AMS 2 Pro, drying, and external spool ([720bcbe](https://github.com/joberthel/bambu-sprout/commit/720bcbe9f5c166b019ae2a8ac8a2fef8b807d4f3))
* **web:** upgrade CameraFeed with poster, fullscreen, recovery, and light toggle ([8b8c336](https://github.com/joberthel/bambu-sprout/commit/8b8c336bc0346881a223005c959eca88ba08c196))
* **web:** upgrade FileBrowser with print options and timelapse preview ([7abcbc9](https://github.com/joberthel/bambu-sprout/commit/7abcbc9b50d7489aa6f794a30b02c0f2a4c50c5e))


### Bug Fixes

* **api:** align HMS severity inference with Bambu protocol and encode Wiki URLs ([0d79dae](https://github.com/joberthel/bambu-sprout/commit/0d79dae75c8738397e405d290ddef7e9571844f4))
* **api:** harden mock transitions, gcode parsing, and read-only guard ([80541af](https://github.com/joberthel/bambu-sprout/commit/80541afd352c0157c020b33ab10870307581e1f0))
* **api:** harden MQTT parsing, WS error handling, and shutdown ([8357414](https://github.com/joberthel/bambu-sprout/commit/8357414867c9554da828de081739091ad85f08fd))
* **api:** log caught printer command failures ([4618487](https://github.com/joberthel/bambu-sprout/commit/4618487fc848f5c92ade088c1238f0c22b0e4742))
* **api:** prevent FTPS queue deadlock, fix project_file schema, and guard stream errors ([11718dc](https://github.com/joberthel/bambu-sprout/commit/11718dc1493aa131117684514405b4d7ab83bc50))
* **api:** tighten jog schema bounds and clamp BambuBridge temperatures ([5609666](https://github.com/joberthel/bambu-sprout/commit/560966662e7f926f88764c5723d41bbb87a1a265))
* **api:** tighten SPA fallback segment and method boundaries ([6a39c95](https://github.com/joberthel/bambu-sprout/commit/6a39c95ce0e48115e2af2eadb5652d4a2f4b9714))
* **api:** use reply.raw close and preClose hook for camera proxy ([ad1ecd3](https://github.com/joberthel/bambu-sprout/commit/ad1ecd3701636a68277afafbe6307c532eafeef6))
* **docker:** enforce frozen lockfile and trim runtime image ([78665f0](https://github.com/joberthel/bambu-sprout/commit/78665f05ddc46c14e09bf27d3aad61310dca8aed))
* go2rtc config ([e80e416](https://github.com/joberthel/bambu-sprout/commit/e80e41611dbe7435fa3fba8c83c29555c9d1f5b4))
* remove host network mode ([4de7338](https://github.com/joberthel/bambu-sprout/commit/4de733848122f6b71d960a190655f031e6dfbf92))
* set version to 0.0.0 ([cf6470b](https://github.com/joberthel/bambu-sprout/commit/cf6470be8d051b27208211d57b82c8f91b0e5a6f))
* specify version ([f0e87c5](https://github.com/joberthel/bambu-sprout/commit/f0e87c54fbe820f33ae2208e14f2dec348d7cb9e))
* specify version ([c28cf6d](https://github.com/joberthel/bambu-sprout/commit/c28cf6d1e5842509a583b4a9807774715269d2af))
* **web:** cap CameraFeed stall recovery retries and guard live state ([34d5752](https://github.com/joberthel/bambu-sprout/commit/34d5752a7a15a84d82c51f8bb4811f3b7425adda))
* **web:** enable PWA manifest credentials, segment denylist, and instant online recovery ([46d0ea9](https://github.com/joberthel/bambu-sprout/commit/46d0ea9a2783347b6170914d621088dfe76e6755))
* **web:** fix ControlDrawer temp input coercion, sticky alert, and fan drag ([ccf0715](https://github.com/joberthel/bambu-sprout/commit/ccf071508cf28341d87f0755d26bd4f8c7e07d36))
* **web:** handle offline printer badge, progress aria label, and WS meta cleanup ([079d984](https://github.com/joberthel/bambu-sprout/commit/079d984365600c27966e9bb0e878ad17f15f89e7))
* **web:** harden AmsStatus slot matching and empty tray rendering ([582aa47](https://github.com/joberthel/bambu-sprout/commit/582aa47202a205f44088320eeab4101e7252d9b4))
* **web:** harden CameraFeed visibility, backoff, iOS fullscreen, and a11y ([9d66cd6](https://github.com/joberthel/bambu-sprout/commit/9d66cd61b1289412c5c9bc74e5c2f7ebe211fc39))
* **web:** harden ControlDrawer safety, overlay focus trap, and ui primitives ([5f35cec](https://github.com/joberthel/bambu-sprout/commit/5f35cec1a7139961a3574205f75cf24d5c528c3e))
* **web:** harden FileBrowser modal safety, plate validation, and video cleanup ([e663d8a](https://github.com/joberthel/bambu-sprout/commit/e663d8a6e3f7db46863386a7c54cf5b2be02c542))
* **web:** harden HmsBanner ARIA live region, Wiki URL origin check, and fallbacks ([09b83ce](https://github.com/joberthel/bambu-sprout/commit/09b83ce3534e807f1c845f608d8d839b708a665a))
* **web:** preserve preview video ref owner across v-for switches ([2cea0e9](https://github.com/joberthel/bambu-sprout/commit/2cea0e90422a869b2eb17d0194485ab1017d81ea))
* **web:** remove outdated single-consumer camera hint ([8822e1d](https://github.com/joberthel/bambu-sprout/commit/8822e1d3abc1f31f5e53014d16eb1234edbcec78))
