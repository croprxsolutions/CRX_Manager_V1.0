import { AttributionControl } from 'react-map-gl/maplibre';
import { mapAttribution } from './mapCredits';
import type { MapPicture } from './mapPreferences';

export default function MapPictureAttribution({ picture, googleCredit }: { picture: MapPicture | null; googleCredit: string | null }) {
  if (!picture) return null;
  if (picture !== 'google') return <AttributionControl key={picture} position="bottom-right" compact={false} customAttribution={mapAttribution(picture)} />;
  if (!googleCredit) return null;
  return (
    <div className="crx-google-picture-credit absolute bottom-0 right-0 flex max-w-full flex-wrap items-center justify-end gap-x-2.5 bg-white px-2.5 pb-[5px] pt-2.5 text-xs text-gray-800">
      <img src="/google-maps-attribution.svg" alt="Google Maps" className="h-[18px] w-auto shrink-0" />
      <span className="break-words">{googleCredit}</span>
    </div>
  );
}
