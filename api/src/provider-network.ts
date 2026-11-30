import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';
import { parse } from 'ipaddr.js';
import { Agent } from 'undici';

const publicAddresses = new Agent({
  connections: 2,
  connect: {
    lookup(hostname, options, callback) {
      lookup(hostname, { all: true, family: options.family, order: 'verbatim' }).then(addresses => {
        if (!addresses.length || addresses.some(({ address }) => parse(address).range() !== 'unicast')) {
          throw new Error('Provider must resolve to public addresses.');
        }
        // Undici connects to the same addresses that were checked above.
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      }).catch(error => callback(error, '', 0));
    },
  },
});

export function compatibleBaseUrl(value?: string) {
  const error = '请输入厂商文档提供的 HTTPS Base URL，例如 https://api.example.com/v1。';
  let url: URL;
  try { url = new URL(value ?? ''); }
  catch { throw new BadRequestException(error); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) || isIP(url.hostname)) {
    throw new BadRequestException(error);
  }
  return url.href.replace(/\/+$/, '');
}

export function providerFetch(baseURL: string, custom: boolean): typeof fetch {
  const origin = new URL(baseURL).origin;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin || url.username || url.password) throw new Error('Unexpected model request origin.');
    const options: RequestInit & { dispatcher?: Agent } = {
      ...init, redirect: 'error', ...(custom ? { dispatcher: publicAddresses } : {}),
    };
    return fetch(input, options);
  };
}
