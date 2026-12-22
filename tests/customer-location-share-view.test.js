const fs = require('node:fs');

describe('customer detail location share', () => {
  const html = fs.readFileSync('views/customer-detail.html', 'utf8');

  it('renders a labelled location quick action', () => {
    expect(html).toMatch(/id="btnShareLocation"/);
    expect(html).toMatch(/>Xem vị trí<\/span>/);
    expect(html).toMatch(/class="cd-quick-btn cd-quick-btn-zalo" id="btnShareLocation"/);
  });

  it('opens a Google Maps link from the saved GPS without auto-sending to Zalo', () => {
    expect(html).toMatch(/function shareLocationZalo/);
    expect(html).toMatch(/google\.com\/maps\/search\/\?api=1&query=/);
    expect(html).toMatch(/window\.open\(mapUrl, '_blank', 'noopener,noreferrer'\)/);
    expect(html).not.toMatch(/shareLocationZalo[\s\S]{0,600}share-location-zalo/);
  });
});
