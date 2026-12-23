import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { GoogleStreetViewService, withStreetViewEmbedUrl } from '../src/services/google-street-view.service';

const input = { bagVboId: '0394010000306442', latitude: 52.31518251, longitude: 4.65936206 };
const metadata = { configured: true, available: true, panoramaId: 'test-pano', latitude: null, longitude: null, capturedAt: null, status: 'OK' };

test('one backend key builds the embed; rotating it does not reuse a cached credential', () => {
  const original = process.env.GOOGLE_MAPS_API_KEY;
  try {
    process.env.GOOGLE_MAPS_API_KEY = ' test-first-key ';
    const first = new URL(withStreetViewEmbedUrl(metadata, input).streetViewEmbedUrl!);
    assert.equal(first.origin, 'https://www.google.com');
    assert.equal(first.pathname, '/maps/embed/v1/streetview');
    assert.equal(first.searchParams.get('key'), 'test-first-key');
    assert.equal(first.searchParams.get('pano'), 'test-pano');
    assert.equal(first.searchParams.get('location'), '52.31518251,4.65936206');
    assert.equal(first.searchParams.has('source'), false);
    process.env.GOOGLE_MAPS_API_KEY = 'test-rotated-key';
    assert.equal(new URL(withStreetViewEmbedUrl(metadata, input).streetViewEmbedUrl!).searchParams.get('key'), 'test-rotated-key');
    assert.equal('streetViewEmbedUrl' in metadata, false);
  } finally {
    if (original === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = original;
  }
});

test('missing key or missing imagery never creates a broken iframe URL', () => {
  const original = process.env.GOOGLE_MAPS_API_KEY;
  try {
    delete process.env.GOOGLE_MAPS_API_KEY;
    assert.equal(withStreetViewEmbedUrl(metadata, input).streetViewEmbedUrl, null);
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    assert.equal(withStreetViewEmbedUrl({...metadata, available:false}, input).streetViewEmbedUrl, null);
  } finally {
    if (original === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = original;
  }
});

test('cached panoramas render without another Google request and no key is added to the snapshot', async () => {
  const original = process.env.GOOGLE_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;
  try {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    globalThis.fetch = async () => { throw Error('A cached panorama must not fetch Google'); };
    const prisma = {
      property: { findUnique: async () => ({ id: 1 }) },
      propertySourceCall: { findFirst: async () => ({ sourceSnapshot: { normalizedPayload: metadata } }) },
    } as unknown as PrismaClient;
    const result = await new GoogleStreetViewService(prisma).getMetadata(input);
    assert.ok(withStreetViewEmbedUrl(result, input).streetViewEmbedUrl);
    assert.equal(JSON.stringify(metadata).includes('test-key'), false);
    assert.equal('streetViewEmbedUrl' in result, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (original === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = original;
  }
});
