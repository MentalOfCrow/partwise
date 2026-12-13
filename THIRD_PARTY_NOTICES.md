# Third-party notices

Partwise itself is licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only); see LICENSE.

This file lists the third-party npm packages inside the dashboard bundle that is built from dashboard/app-src. Their
names, versions and licenses come from its lockfile, dashboard/app-src/package-lock.json. Each package's own license
file, where the package ships one, sits in its folder under dashboard/app-src/node_modules after npm ci. Regenerate
this list whenever that lockfile changes.

## Runtime packages

This table holds every lockfile entry that is not marked dev-only (49 entries). A few of them may add no code to the
bundle (type packages, or code the bundler drops as unused); they are listed because the lockfile does not mark them
dev-only.

| Package | Version | License |
|---|---|---|
| @floating-ui/core | 1.8.0 | MIT |
| @floating-ui/dom | 1.8.0 | MIT |
| @floating-ui/react-dom | 2.1.9 | MIT |
| @floating-ui/utils | 0.2.12 | MIT |
| @radix-ui/primitive | 1.2.0 | MIT |
| @radix-ui/react-arrow | 1.1.17 | MIT |
| @radix-ui/react-compose-refs | 1.1.5 | MIT |
| @radix-ui/react-context | 1.3.0 | MIT |
| @radix-ui/react-dialog | 1.3.1 | MIT |
| @radix-ui/react-dismissable-layer | 1.2.1 | MIT |
| @radix-ui/react-focus-guards | 1.2.0 | MIT |
| @radix-ui/react-focus-scope | 1.3.1 | MIT |
| @radix-ui/react-id | 1.1.4 | MIT |
| @radix-ui/react-popper | 1.4.0 | MIT |
| @radix-ui/react-portal | 1.2.0 | MIT |
| @radix-ui/react-presence | 1.1.11 | MIT |
| @radix-ui/react-primitive | 2.2.0 | MIT |
| @radix-ui/react-slot | 1.5.0 | MIT |
| @radix-ui/react-tooltip | 1.4.1 | MIT |
| @radix-ui/react-use-callback-ref | 1.1.5 | MIT |
| @radix-ui/react-use-controllable-state | 1.3.0 | MIT |
| @radix-ui/react-use-effect-event | 0.0.5 | MIT |
| @radix-ui/react-use-layout-effect | 1.1.4 | MIT |
| @radix-ui/react-use-rect | 1.1.4 | MIT |
| @radix-ui/react-use-size | 1.1.5 | MIT |
| @radix-ui/react-visually-hidden | 1.2.13 | MIT |
| @radix-ui/rect | 1.1.3 | MIT |
| @tanstack/query-core | 5.104.2 | MIT |
| @tanstack/query-persist-client-core | 5.104.2 | MIT |
| @tanstack/query-sync-storage-persister | 5.104.2 | MIT |
| @tanstack/react-query | 5.104.2 | MIT |
| @tanstack/react-query-persist-client | 5.104.2 | MIT |
| @types/react | 19.3.0 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| aria-hidden | 1.2.6 | MIT |
| clsx | 2.1.1 | MIT |
| csstype | 3.2.3 | MIT |
| detect-node-es | 1.1.0 | MIT |
| get-nonce | 1.0.1 | MIT |
| lucide-react | 1.57.0 | ISC |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| react-remove-scroll | 2.7.2 | MIT |
| react-remove-scroll-bar | 2.3.8 | MIT |
| react-style-singleton | 2.2.3 | MIT |
| scheduler | 0.28.0 | MIT |
| tslib | 2.8.1 | 0BSD |
| use-callback-ref | 1.3.3 | MIT |
| use-sidecar | 1.1.3 | MIT |

## Build tools whose output is in the bundle

These packages are dev-only build tools, but part of their output ships inside the bundle.

| Package | Version | License | Output in the bundle |
|---|---|---|---|
| rolldown | 1.2.14 | MIT | The module interop helpers (CommonJS wrapping and namespace objects) |
| tailwindcss | 4.3.3 | MIT | The base styles, theme variables and utility classes compiled into the bundle CSS |
| vite | 8.3.4 | MIT | The module preload polyfill, the lazy-load preload helper and the lazy-chunk dependency map |

## Everything else

The remaining 97 lockfile entries are dev-only build and type tools that are not in the bundle.
