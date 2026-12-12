/** Whole-site exclusion rules shared by the worker, settings and popup. */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'siteExclusions';
  const MAX_RULES = 250;

  function normalize(value) {
    if (typeof value !== 'string') return null;
    const parts = /^(?:(https?|\*):\/\/)?(\*\.)?([^\s/:?#@*\\%]+)(?:\/\*?)?$/i.exec(value.trim());
    if (!parts) return null;
    let host;
    try { host = new URL('https://' + parts[3]).hostname; } catch (_) { return null; }
    if (host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
    if (parts[2] && /^(?:\d+\.){3}\d+$/.test(host)) return null;
    return (parts[1]?.toLowerCase() || '*') + '://' + (parts[2] || '') + host + '/*';
  }

  function rules(values) {
    if (!Array.isArray(values)) return [];
    return [...new Set(values.map(normalize).filter(Boolean))].slice(0, MAX_RULES);
  }

  function isExcluded(urlValue, values) {
    let url;
    try { url = new URL(urlValue); } catch (_) { return false; }
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    return rules(values).some(pattern => {
      const [scheme, hostPattern] = pattern.slice(0, -2).split('://');
      if (scheme !== '*' && url.protocol !== scheme + ':') return false;
      const host = url.hostname;
      if (!hostPattern.startsWith('*.')) return host === hostPattern;
      const suffix = hostPattern.slice(2);
      return host === suffix || host.endsWith('.' + suffix);
    });
  }

  global.RemapadSiteExclusions = { STORAGE_KEY, MAX_RULES, normalize, rules, isExcluded };
})(globalThis);
