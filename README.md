# Birikim Kasası — Şifreli Altın & Döviz Portföy Takibi

GitHub Pages üzerinde **tamamen ücretsiz** barındırabileceğiniz, **şifre korumalı (AES-256-GCM)**, canlı kurlarla otomatik güncellenen kişisel finans ve birikim takip uygulaması.

## Özellikler

- **Gerçek Şifre Koruması (Sıfır Bilgi / Zero-Knowledge):**
  - Verileriniz tarayıcı içinde **PBKDF2 (310.000 tur, SHA-256) + AES-256-GCM** ile şifrelenir.
  - Şifreniz hiçbir dosyada veya sunucuda saklanmaz; sayfa linkini bilen bir kişi yalnızca kilit ekranını görür.
  - Hareketsizlikte otomatik kilitleme ve tek tıkla **Gizlilik Modu** (tutarları bulanıklaştırma).
- **Otomatik Canlı Kurlar (Ücretsiz & API Anahtarsız):**
  - Gram Altın, Çeyrek, Yarım, Tam, Cumhuriyet, 22 Ayar Bilezik, USD, EUR, GBP, CHF, Gram Gümüş ve TL Nakit.
  - **Alış (Bozdurma)** / **Satış** / **Orta Kur** seçenekleri ve istenen varlık için manuel kur tanımlama.
  - Toplam portföy değerini **₺, $, € veya Gram Altın** cinsinden tek tıkla görüntüleme.
- **Alım / Satım Muhasebesi:**
  - Ağırlıklı ortalama maliyet hesabı, açık pozisyon kâr/zararı ve satışlardan gerçekleşen net kâr.
  - Varlık dağılımı (Donut) ve zaman içi birikim gelişimi grafikleri.
  - İşlem arama, filtreleme, **CSV ve JSON dışa aktarma**, **Not Defteri (`.txt`) / CSV / JSON toplu içe aktarma** (ör. `23 mart 2026 16.28 gram 100 bin` satırlarını otomatik tanır) ve hızlı kur çevirici.
- **Ücretsiz Yedekleme & Çoklu Cihaz Eşitleme:**
  - Tek tıkla **AES-256 şifreli `.kasa.json` yedek** indirip başka cihaza yükleyebilirsiniz.
  - İsteğe bağlı olarak sadece `gist` izinli bir GitHub Personal Access Token ile telefon ve bilgisayar arasında **Gizli GitHub Gist** üzerinden %100 ücretsiz ve uçtan uca şifreli senkronizasyon yapabilirsiniz.

## GitHub Pages'e Ücretsiz Yayınlama (3 Adım)

1. GitHub'da yeni bir depo (repository) oluşturun (ör. `birikim-kasasi`) ve bu klasördeki dosyaları (`index.html`, `style.css`, `crypto.js`, `rates.js`, `importer.js`, `app.js`, `README.md`) yükleyin.
2. Depo sayfasında **Settings → Pages** menüsüne gidin.
3. **Build and deployment → Source** bölümünden **Deploy from a branch** seçin, dal olarak `main` (klasör `/ (root)`) seçip **Save** butonuna basın.

1–2 dakika içinde siteniz `https://<kullanici-adiniz>.github.io/birikim-kasasi/` adresinde ücretsiz olarak yayına alınacaktır.

## Telefon ve Bilgisayar Arasında Ücretsiz Eşitleme (İsteğe Bağlı)

1. GitHub → **Settings → Developer settings → Personal access tokens → Tokens (classic)** yolundan yalnızca **`gist`** kutucuğu işaretli bir token oluşturun.
2. Uygulamada **Güvenlik & Yedekleme** sekmesine gelip token'ı yapıştırın ve **Gist'e Kaydet & Eşitle** butonuna tıklayın.
3. Oluşan **Gist ID**'yi not alın. Telefonunuzdan sayfayı açtığınızda **GitHub Gist'ten Getir** seçeneğiyle aynı token ve Gist ID'yi girip kendi ana şifrenizle kasanızı açabilirsiniz.
