# csgoSkinStatistics

A very simple site designed to hit CS2's game coordinator and return information about CS2 items.

### Installation and Setup

After cloning this repository, set the `STEAM_USERNAME` and `STEAM_PASSWORD` environment variables or create a `steam-accounts.json` file following the example in `steam-accounts.json.example` if you need multiple accounts. Run with dotnet. The page will be on localhost:5000.

To work on the page without a Steam account, run it in fixture mode:

```bash
npm run dev:fixtures
```

That serves http://127.0.0.1:5199 with every Steam and Skinport answer read from `fixtures/` (open `/?q=fixture` for the canned inventory), logs in to nothing, and keeps its database in a scratch file. Inspect links that need the Game Coordinator answer 503 there. `scripts/make_fixtures.py` regenerates the fixtures.

### Operations

`GET /health` answers 200 while Steam is accepting inventory fetches and at least one bot account can look items up, and 503 otherwise, with the commit that is live. Point an external monitor at it. It says no more than that, because anyone can read it.

The rest is on a private page, which a production server answers on port 5001 of its own loopback address and nowhere else: what is degraded and why, the bot accounts, memory, and how much the site is used.

```bash
ssh <server> curl -s localhost:5001
```

Usage is totals per day, kept in the database and shown for today, 7 days, 30 days and all time. What has never happened is left out. `Services/UsageCounts.cs` lists every name there is and what it means:

|Names|What is counted|
|-----|---------------|
|`visit`, `from`|Pages opened, by the kind of device and the kind of site they were reached from|
|`search`|What the search box was given, and what it looked like when it could not be read|
|`profile`|What came of asking for an inventory, and how long it took to be on the page|
|`page`, `inventory`, `api`|Item lookups, by who asked and how they were answered|
|`3d`, `light`|The 3D view: drawn, how soon, what was used, which light was chosen, or why it could not be drawn|
|`use`|The filters, sorting, links and the rest of the page's controls|
|`error`|Errors that nothing caught, by the script they were in|

After them come the finishes looked up most, by name, once they have been looked up 10 times.

These are totals and nothing else. No address, visitor, time of day, typed text or item number is kept with them, no two of them are kept together, and what a page says of itself (`wwwroot/tally.js`) is at most once each time it is opened. A new count should keep to that. `PrivatePort` moves the page, or turns it off with 0; do not point a proxy at it.

The knobs an operator is most likely to need are in `appsettings.json` (or an `appsettings.Production.json` next to the published app): `Steam:UserAgent`, the `SteamEgress` pacing, and the `InventorySnapshots` retention.

### API

Endpoint: https://skinstats.app/api

#### Usage

##### Pre-Parsed Inspect Link Elements (preferred)

|Parameter|Description                                   |
|---------|----------------------------------------------|
|s        |Required (used if item from inventory, else 0)|
|a        |Required (inspect link 'a' parameter)         |
|d        |Required (inspect link 'd' parameter)         |
|m        |Required (used if item from market, else 0)   |

Example Inventory Item

`https://skinstats.app/api?s=76561198261551396&a=12256887280&d=2776544801323831695&m=0`

Example Market Item

`https://skinstats.app/api?m=563330426657599553&a=6710760926&d=9406593057029549017&s=0`

##### Full Inspect URL

|Parameter|Description                         |
|---------|------------------------------------|
|url      |Required (full inspect link of item)|

Example Inventory Item

`https://skinstats.app/api?url=steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198261551396A12256887280D2776544801323831695`

Example Market Item

`https://skinstats.app/api?url=steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20M625254122282020305A6760346663D30614827701953021`

#### Response

|Attribute |Type   |Description                                    |
|----------|-------|-----------------------------------------------|
|itemid    |integer|Item ID                                        |
|defindex  |integer|Weapon ID                                      |
|paintindex|integer|Numerical ID for the skin                      |
|rarity    |integer|Rarity value                                   |
|quality   |integer|Quality value                                  |
|paintwear |float  |Wear of the skin (0-1)                         |
|paintseed |integer|How the skin texture is placed                 |
|inventory |integer|Inventory ID                                   |
|origin    |integer|Origin of the weapon                           |
|stattrak  |integer|1 if stattrak, 0 if not                        |
|weapon    |string |Name of the weapon                             |
|skin      |string |Name of the skin                               |
|special   |string |Special attributes of the skin (i.e. "Phase 1")|

##### Errors

Every error, on every endpoint, is a status code and a JSON body of the form `{ "error": "..." }`. The status says whose failure it was:

|Status|Meaning                                                                             |
|------|------------------------------------------------------------------------------------|
|400   |The request is malformed: a missing or unparseable parameter                         |
|403   |The inventory is private                                                            |
|404   |Nothing by that name: an unknown custom URL, an account with no CS2 items, or an item the Game Coordinator did not return|
|429   |Too many requests from you                                                          |
|503   |Steam answered with an error, with something unreadable, too late or not at all, or this server is holding back from it for the moment; try again shortly. When Steam is rate limiting this server, `Retry-After` says how long for|
|500   |A bug here                                                                          |

The upstream failures are 503 rather than 502 and 504 because a proxy in front of a server commonly replaces those two with an error page of its own, and the `error` text would not survive it.

If you hit one that looks wrong, feel free to open an Issue on GitHub.
