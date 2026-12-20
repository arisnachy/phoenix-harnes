# Agent Note: Readable chat portraits

Status: implemented

## Problem

The conversation displays a 768-pixel portrait in a 49-pixel desktop frame; it has less visible detail than the larger preview in Profile. New uploads also undergo lossy re-encoding after the user selects a crop.

## Decision

Conversation reserves room for a 56-pixel portrait and switches to 46 pixels in narrow views. Saving an uploaded photo uses high-quality resampling and lossless PNG after applying the existing crop controls. The avatar stays in private local storage.

## Alternatives considered

- Sharpening the raster with a CSS filter can introduce halos and does not recover lost detail.
- Cropping existing portraits again would override the user's saved composition.

## Consequences

The larger frame applies to already saved photos, without migrating or replacing their files. Lossless encoding applies only to new saves and cannot restore detail already lost in an existing image.
