import { appConfig } from "../config/env";

export interface LookupParams {
  barcode?: string;
  title?: string;
  artist?: string;
}

export interface TrackItem {
  position?: string | number;
  title?: string;
  duration?: string;
}

export interface ReleaseData {
  mbid?: string;
  title?: string;
  artist?: string;
  date?: string;
  year?: string | number;
  country?: string;
  barcode?: string;
  labels?: string[];
  catalog_numbers?: string[];
  formats?: string[];
  tracklist?: TrackItem[];
  cover_blob?: string | null;
}

export interface LookupResponse {
  found?: boolean;
  release?: ReleaseData | null;
}

export async function lookupRelease(params: LookupParams): Promise<LookupResponse> {
  const url = new URL(`${appConfig.apiBaseUrl.replace(/\/+$/, "")}/lookup`);

  if (params.barcode?.trim()) {
    url.searchParams.set("barcode", params.barcode.trim());
  }
  if (params.title?.trim()) {
    url.searchParams.set("title", params.title.trim());
  }
  if (params.artist?.trim()) {
    url.searchParams.set("artist", params.artist.trim());
  }

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Lookup failed with status ${response.status}`);
  }

  return (await response.json()) as LookupResponse;
}