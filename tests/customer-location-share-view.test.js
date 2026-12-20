const fs = require('node:fs');

describe('customer detail location share', () => {
  const html = fs.readFileSync('views/customer-detail.html', 'utf8');

  it('renders an admin-only Zalo location quick action', () => {
    expect(html).toMatch(/id="btnShareLocation"/);
    expect(html).toMatch(/Gửi vị trí Zalo/);
  });

  it('posts only the customer id and never sends arbitrary message text', () => {
    expect(html).toMatch(/function shareLocationZalo/);
    expect(html).toMatch(/\/api\/customers\/' \+ customerId \+ '\/share-location-zalo/);
    expect(html).not.toMatch(/shareLocationZalo[\s\S]{0,500}message:/);
  });
});
