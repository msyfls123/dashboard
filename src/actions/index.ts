import { auth } from './auth';
import { bucket } from './bucket';
import { health } from './health';
import { parking } from './parking';
import { room } from './room';
import { upload } from './upload'

export const server = {
  auth,
  bucket,
  health,
  room,
  upload,
  parking,
}
