namespace CSGOSkinAPI.Services
{
    // The JSON an item is reported as. These build the anonymous objects the /api and
    // /api/inventory responses are serialized from - the field names here ARE the contract the
    // browser reads, which is why the unit tests assert on the serialized JSON rather than on
    // these types.
    //
    // Static, with the catalog and price services passed in rather than held, because building a
    // response needs no controller state: it is a projection of a decoded item plus the two
    // lookups (decal names/images, Skinport prices) that fill it out.
    internal static class ItemResponse
    {
        // `itemInfo` is for a caller that has already looked the item up (the inventory projection
        // needs its PriceVersion before it gets here) and would otherwise pay for the lookup twice.
        internal static object CreateResponse(CEconItemPreviewDataBlock item, ConstDataService constDataService, PriceService priceService, ulong s, ulong a, ulong d, ulong m, ItemInformation? itemInfo = null, bool includePrice = true)
        {
            itemInfo ??= constDataService.GetItemInformation(item);
            // Only a gun's decals are priced - see TakesStickers.
            var decalPrices = TakesStickers(item.defindex) ? priceService : null;

            return new
            {
                // Left out (null) when this is nested in an inventory item, which already carries
                // the price one level up - see InventoryItemResponse.
                price = includePrice ? BuildPrice(priceService, itemInfo.MarketHashName, itemInfo.PriceVersion) : null,
                item.itemid,
                item.defindex,
                item.paintindex,
                item.rarity,
                item.quality,
                item.paintwear,
                item.paintseed,
                item.inventory,
                item.origin,
                stattrak = item.ShouldSerializekilleatervalue(),
                // The decoded cert/GC item carries the live kill count for free (proto field
                // 10); null for non-StatTrak items. Cached items keep it via the killeatervalue
                // column (see below) - older cached rows that predate that column report null.
                stattrak_kills = item.StatTrakKills(),
                souvenir = itemInfo.IsSouvenir,
                market_hash_name = itemInfo.MarketHashName,
                special = itemInfo.Special,
                weapon = itemInfo.Type,
                skin = itemInfo.Name,
                wear_name = itemInfo.WearName,
                rarity_name = itemInfo.RarityName,
                quality_name = itemInfo.QualityName,
                origin_name = itemInfo.OriginName,
                paintwear_float = itemInfo.PaintWear,
                is_knife_or_glove = itemInfo.IsKnifeOrGlove,
                image = constDataService.ResolveSkinImage(item.defindex, item.paintindex),
                // Ordered arrays; `slot` is NOT unique — CS2 stacks multiple stickers in one
                // slot (verified live), so these stay positional. Each decal is resolved to its
                // name + image here so the client renders straight from the response and never
                // downloads the full catalog. Only `wear` (scrape level) travels alongside.
                stickers = item.stickers.Select(s => MakeStickerDto(s, constDataService, decalPrices)).ToArray(),
                keychains = item.keychains.Select(k => MakeKeychainDto(k, constDataService, decalPrices)).ToArray(),
                s,
                a,
                d,
                m
            };
        }

        // Skinport base price for a market_hash_name, or null when we have nothing to show.
        //
        // `value` is the headline: our best estimate of what the item sells for, which is a median
        // of recent completed sales wherever we have one and a listing price only as a fallback.
        // `basis` names which, so the client can say so rather than presenting a guess and a
        // measured sale price identically. May be approximate (an ask, a stale sale, a pooled
        // Doppler phase, or an adjacent wear) - the client prefixes a "~" then. `min` and
        // `suggested` carry the live-listing detail when the item is listed at all. Cents keep the
        // value exact; the client formats it.
        //
        // `version` is the Doppler phase or gem when the caller knows it (see
        // ItemInformation.PriceVersion); with it the price is that phase's own, not the blend of
        // every phase sharing the name.
        //
        // `compact` leaves out `currency` and `source`, which are the same for every price we
        // serve: /api/inventory states them once for the whole response rather than once per item.
        internal static object? BuildPrice(PriceService priceService, string marketHashName,
            string? version = null, bool compact = false)
        {
            var price = priceService.Resolve(marketHashName, version);
            if (price == null || price.ValueCents == null)
            {
                return null;
            }
            var basis = price.Basis switch
            {
                PriceBasis.Sale => "sale",
                PriceBasis.Listing => "listing",
                PriceBasis.StaleSale => "stale-sale",
                PriceBasis.NearestWearSale => "nearest-wear-sale",
                _ => "nearest-wear-listing",
            };
            if (compact)
            {
                return new
                {
                    value = price.ValueCents,
                    basis,
                    sale_volume = price.SaleVolume,
                    window = price.SaleWindow,
                    min = price.MinCents,
                    suggested = price.SuggestedCents,
                    approximate = price.Approximate,
                };
            }
            return new
            {
                value = price.ValueCents,
                basis,
                sale_volume = price.SaleVolume,
                window = price.SaleWindow,
                min = price.MinCents,
                suggested = price.SuggestedCents,
                currency = PriceService.Currency,
                source = PriceSource,
                approximate = price.Approximate,
            };
        }

        // Where every price we serve comes from.
        internal const string PriceSource = "skinport";

        // Stickers and charms are applied to guns, and guns are the item definitions below the
        // first knife's (500). On anything else the "sticker" is not something applied: it is the
        // item itself (an unapplied sticker lists its own kit, and is priced as the item it is) or
        // a patch on an agent, which trades under another name. Pricing those as applied stickers
        // would count the first twice and misname the second.
        internal static bool TakesStickers(uint defindex) => defindex is > 0 and < 500;

        // What one more of this decal costs today, in cents, or null when we do not know. This is
        // the price of the unapplied sticker or charm - what was spent putting it there, not what
        // it adds to the item, which is a fraction of it and nobody's feed reports. So it is
        // reported beside the item's price and never added to it.
        private static int? DecalPrice(PriceService? prices, string prefix, string? name) =>
            prices == null || string.IsNullOrEmpty(name) ? null : prices.Resolve(prefix + name)?.ValueCents;

        // `prices` is null for a caller that wants the decal described but not priced.
        internal static object MakeStickerDto(CEconItemPreviewDataBlock.Sticker s, ConstDataService constData,
            PriceService? prices = null)
        {
            var kit = constData.ResolveSticker(s.sticker_id);
            return new
            {
                s.slot,
                s.sticker_id,
                s.wear,
                rotation = s.Rotation(),
                offset_x = s.OffsetX(),
                offset_y = s.OffsetY(),
                pattern = s.Pattern(),
                name = kit?.Name ?? "",
                image = kit?.Image ?? "",
                price = DecalPrice(prices, "Sticker | ", kit?.Name),
            };
        }

        // A charm, or a Sticker Slab. A slab is a single-use charm that seals a sticker inside
        // it; the sealed sticker's id rides in proto field 12 (see StickerSlab). When present we
        // display the sealed sticker (the slab container itself isn't in our keychain catalog)
        // and flag it, so the client can mark it as a slab.
        internal static object MakeKeychainDto(CEconItemPreviewDataBlock.Sticker k, ConstDataService constData,
            PriceService? prices = null)
        {
            var wrapped = StickerSlab.GetWrappedStickerId(k);
            var kit = wrapped != 0 ? constData.ResolveSticker(wrapped) : constData.ResolveKeychain(k.sticker_id);
            return new
            {
                k.slot,
                k.sticker_id,
                k.wear,
                rotation = k.Rotation(),
                offset_x = k.OffsetX(),
                offset_y = k.OffsetY(),
                pattern = k.Pattern(),
                name = kit?.Name ?? "",
                image = kit?.Image ?? "",
                // A slab is not the sticker sealed in it, and we have no feed name for one.
                price = wrapped != 0 ? null : DecalPrice(prices, "Charm | ", kit?.Name),
                slab = wrapped != 0,
                wrapped_sticker = wrapped,
            };
        }
    }
}
