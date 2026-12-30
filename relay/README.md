# A relay of your own on Cloudflare

When you share a project of the browser edition, something has to pass on what each of you types. This folder is that relay, made for Cloudflare's free plan. It passes on encrypted changes and keeps them for 30 days after the last visit. It can't read them.

You need it only if you share. The people who get your link need nothing.

## Put it up

It takes a computer with [Node.js](https://nodejs.org) 22 or newer, and a Cloudflare account. If you have none, the third step lets you make one.

1. Download Open-OverLeaf (on its GitHub page, **Code**, then **Download ZIP**) and unpack it.
2. Open a terminal in its folder `relay` and run `npm ci`.
3. Run `npx wrangler login`. Your browser opens and asks whether Wrangler, the tool of Cloudflare, may use your account.
4. Run `npx wrangler deploy`. The first time, it asks you to choose a name that your address will have in it. At the end it shows the address, such as `https://open-overleaf-relay.yourname.workers.dev`.
5. In Open-OverLeaf, press **Share**, choose **A free Cloudflare relay of your own**, enter that address and press **Try it**.

To take it down, run `npx wrangler delete` in the same folder. The projects stay in the browsers of everyone who opened them.

## What it costs

Nothing on the free plan. When a limit of the day is reached, sharing stops until midnight UTC and no bill comes. Your text stays in your browser and goes out later. Read on December 30, 2026, the limits were 100,000 requests a day (20 messages count as one), 100,000 written rows a day and 5 GB of storage. A shared project can have 60 MB here.

Cloudflare can change this. The current numbers are on its [pricing page](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Who can use it

Everyone who knows its address can have projects of their own on it, and so use up what your account may use in a day. Nobody can get into a project without its link. The address is in every link you send, so give the links only to people you trust with that. If somebody uses it up, `npx wrangler delete` takes the relay down, and another name in `wrangler.jsonc` gives it another address.

## What was tested

The tests of Open-OverLeaf run this relay in Cloudflare's local runtime on one computer. Nobody has run it on Cloudflare itself yet.

To try it on your own computer without an account, run `npx wrangler dev` and use `ws://localhost:8787` as the address.
