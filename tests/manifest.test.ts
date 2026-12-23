/**
 * Nothing in the extension is for web pages to load. Listing the PDF viewer let
 * any site frame it with an address of its own choosing, fetched with the
 * reader's cookies.
 */
import { describe, it, expect } from 'vitest';
import config from '../wxt.config';

describe('manifest', () => {
  it('exposes no file to web pages', () => {
    expect(config.manifest).not.toHaveProperty('web_accessible_resources');
  });
});
