/* Pack sizes, used to compare the same item across stores.

   Items sold by the pound need no entry. For the rest, give the item's
   normalized name, the store, and `oz` per pack (or `ct` when sold by count).

   from: 'receipt' = the size is printed on the receipt
         'listing' = the store's or a retailer's product listing shows it
         'typical' = the usual size for that pack, not confirmed. The dashboard
                     marks these with "size assumed". */
window.PACK_SIZES = {
  'strawberries': {
    'Publix': { oz: 16, from: 'typical' },
    'Costco': { oz: 32, from: 'listing' }        // item 27003
  },
  'strawberries, organic': {
    'Publix': { oz: 16, from: 'typical' },
    'Costco': { oz: 32, from: 'listing' }        // item 512515
  },
  'blueberries': {
    'Publix': { oz: 11, from: 'receipt' },
    'Costco': { oz: 18, from: 'listing' }        // item 57554
  },
  // Costco sells blackberries in 12 oz and 18 oz packs, and the answer flips
  // between them, so its size is left out until confirmed.
  'blackberries': {
    'Publix': { oz: 6, from: 'typical' }
  },
  'asparagus': {
    'Costco': { oz: 36, from: 'listing' }        // item 94676
  },
  'bananas, organic': {
    'Costco': { oz: 48, from: 'listing' }        // item 2619
  },
  'spring mix, organic': {
    'Publix': { oz: 16, from: 'receipt' },
    'Whole Foods': { oz: 16, from: 'listing' }
  },
  'chobani cookie dough flip': {
    'Publix': { oz: 4.5, from: 'listing' },
    'Whole Foods': { oz: 4.5, from: 'listing' }
  },
  'mini sweet peppers': {
    'Publix': { oz: 8, from: 'receipt' }
  }
};
