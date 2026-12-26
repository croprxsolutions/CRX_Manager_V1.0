import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { todayInBusinessTz } from '../../lib/dateUtils';
import { fetchCurrentWeather } from '../../lib/weatherCapture';
import { useToast } from '../ui/Toast';

const WEATHER_BOXES = ['wind_speed', 'wind_direction', 'temperature', 'humidity'] as const;
type WeatherBox = (typeof WEATHER_BOXES)[number];
type Weather = Record<WeatherBox, string>;

const NOTHING_FETCHED: { boxes: ReadonlySet<WeatherBox>; fieldId: string | null; day: string } = { boxes: new Set(), fieldId: null, day: '' };

/**
 * "Use current weather" on the office Complete Job form (#3269). These readings go on the spray record, so:
 * - a box typed in while the lookup runs keeps what was typed, and is never counted as fetched;
 * - a reply belongs to the job and the opening of the form it was asked for: once the form was closed, or another job came
 *   on screen (also when the first one is back), it is dropped (#3966);
 * - a reply that comes on another day than it was asked for is dropped: it can be the weather of either day;
 * - one day's weather must not be filed for another day, nor one field's for another: the readings keep the day and field they were
 *   looked up for, also when the page stays open past midnight. Moving the date, or a job that now starts
 *   at another field, empties the boxes the lookup filled, corrected ones too, and leaves the typed ones.
 * `fieldId`: the first field the form shows, null when it shows none, undefined while it is still loading.
 */
export function useCompletionWeather(jobId: string | undefined, sprayedOn: string | null, fieldId: string | null | undefined, setInfo: (update: <T extends Weather>(info: T) => T) => void) {
  const { toast } = useToast();
  const [fetching, setFetching] = useState(false);
  const [fetched, setFetched] = useState(NOTHING_FETCHED);
  // One number per lookup: a reply to an earlier one is dropped.
  const lookupRef = useRef(0);
  const typedRef = useRef(new Set<WeatherBox>());

  const dropReply = useCallback(() => { lookupRef.current++; }, []);
  /** The form was closed: a reply still on its way no longer counts. */
  const stop = useCallback(() => {
    dropReply();
    setFetching(false);
  }, [dropReply]);
  /** The boxes were cleared, or hold the saved values again: nothing in them came from a lookup. */
  const forget = useCallback(() => {
    stop();
    setFetched(NOTHING_FETCHED);
  }, [stop]);
  // In a layout effect, so no reply can land between the change of job and this. The cleanup covers leaving the page.
  useLayoutEffect(() => {
    forget();
    return dropReply;
  }, [jobId, forget, dropReply]);

  const lookUp = async (at: { lat: number; lng: number }) => {
    const lookup = ++lookupRef.current;
    const lookedUpFor = { fieldId: fieldId ?? null, day: todayInBusinessTz() };
    typedRef.current = new Set();
    setFetching(true);
    const found = await fetchCurrentWeather(at.lat, at.lng);
    if (lookupRef.current !== lookup) return;
    setFetching(false);
    if (!found) {
      toast('error', 'Could not fetch weather — enter conditions manually');
      return;
    }
    if (todayInBusinessTz() !== lookedUpFor.day) {
      toast('info', 'The day changed while the weather was looked up, so it was not filled in. Look it up again or enter it.');
      return;
    }
    const now: Weather = {
      wind_speed: found.wind_speed_mph.toString(),
      wind_direction: found.wind_direction,
      temperature: found.temperature_f.toString(),
      humidity: found.humidity_pct.toString(),
    };
    const filled = WEATHER_BOXES.filter((box) => !typedRef.current.has(box));
    if (filled.length === 0) {
      toast('info', 'The weather boxes keep what you typed.');
      return;
    }
    setInfo((info) => ({ ...info, ...Object.fromEntries(filled.map((box) => [box, now[box]])) }));
    setFetched((before) => ({ boxes: new Set([...before.boxes, ...filled]), ...lookedUpFor }));
    toast('success', filled.length === WEATHER_BOXES.length ? 'Weather filled from current conditions — adjust if needed'
      : 'Weather filled from current conditions. The boxes you typed in keep what you typed.');
  };

  useEffect(() => {
    if (fetched.boxes.size === 0) return;
    const otherDay = sprayedOn !== null && sprayedOn !== fetched.day;
    const otherField = fieldId !== undefined && fieldId !== fetched.fieldId;
    if (!otherDay && !otherField) return;
    setFetched(NOTHING_FETCHED);
    setInfo((info) => ({ ...info, ...Object.fromEntries([...fetched.boxes].map((box) => [box, ''])) }));
    if (!otherDay) {
      toast('info', "The weather filled from current conditions was taken out because the job's first field changed. Look it up again or enter it.");
      return;
    }
    toast('info', fetched.boxes.size === WEATHER_BOXES.length
      ? 'The weather boxes were emptied because that weather is not from the date sprayed. Enter the weather of that day.'
      : 'The weather filled from current conditions was taken out because it is not from the date sprayed. Check the readings you typed, and enter the rest for that day.');
  }, [fetched, sprayedOn, fieldId, setInfo, toast]);

  return {
    fetching, lookUp, stop, forget,
    type: (box: WeatherBox, value: string) => {
      typedRef.current.add(box);
      setInfo((info) => ({ ...info, [box]: value }));
    },
  };
}
