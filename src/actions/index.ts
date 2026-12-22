import { auth } from './auth';
import { bucket } from './bucket';
import { health } from './health';
import { parking } from './parking';
import { upload } from './upload'

export const server = {
  auth,
  bucket,
  health,
  upload,
  parking,
}
