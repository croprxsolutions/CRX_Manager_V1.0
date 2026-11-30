import { createContext } from 'react';
import type { MapPicture } from './mapPreferences';

export const MapPictureContext = createContext<MapPicture | null>(null);
