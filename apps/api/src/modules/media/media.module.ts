import { Global, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { LocalUploadController } from "./local-upload.controller.js";
import { MediaUrlService } from "./media-url.service.js";
import { MediaService } from "./media.service.js";
import { createStorage, STORAGE } from "./storage.js";

@Global()
@Module({
  controllers: [LocalUploadController],
  providers: [MediaUrlService, MediaService, { provide: STORAGE, inject: [APP_CONFIG], useFactory: (config: AppConfig) => createStorage(config) }],
  exports: [MediaUrlService, MediaService, STORAGE],
})
export class MediaModule {}
