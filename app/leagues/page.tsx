import type { Metadata } from "next";
import {
  absoluteUrl,
  getRobotsMetadata,
  LEAGUES_DESCRIPTION,
  SITE_NAME,
} from "../../lib/seo";
import JsonLd from "../JsonLd";
import SiteNav from "../SiteNav";

const homeUrl = absoluteUrl("/");
const leaguesUrl = absoluteUrl("/leagues");
const organizationId = `${homeUrl}#organization`;

export const metadata: Metadata = {
  title: "歐洲五大聯賽介紹",
  description: LEAGUES_DESCRIPTION,
  alternates: { canonical: leaguesUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "article",
    locale: "zh_TW",
    url: leaguesUrl,
    siteName: SITE_NAME,
    title: `歐洲五大聯賽介紹｜${SITE_NAME}`,
    description: LEAGUES_DESCRIPTION,
    images: [
      {
        url: absoluteUrl("/leagues-og.png"),
        width: 1792,
        height: 1024,
        alt: "英超、西甲、德甲、義甲與法甲介紹",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `歐洲五大聯賽介紹｜${SITE_NAME}`,
    description: LEAGUES_DESCRIPTION,
    images: [absoluteUrl("/leagues-og.png")],
  },
};

const leaguesStructuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": organizationId,
      name: SITE_NAME,
      url: homeUrl,
    },
    {
      "@type": "Article",
      "@id": `${leaguesUrl}#article`,
      headline: "歐洲五大聯賽介紹",
      description: LEAGUES_DESCRIPTION,
      image: [absoluteUrl("/leagues-og.png")],
      inLanguage: "zh-TW",
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": leaguesUrl,
      },
      author: { "@id": organizationId },
      publisher: { "@id": organizationId },
      isPartOf: { "@id": `${homeUrl}#website` },
    },
  ],
};

export default function LeaguesPage() {
  return (
    <>
      <JsonLd data={leaguesStructuredData} />
      <main>
      <SiteNav active="leagues" />
      <header className="hero hero--leagues">
        <div className="hero__inner">
          <p className="eyebrow">THE BIG FIVE · 01</p>
          <h1>五大聯賽介紹</h1>
          <div className="hero__rule" aria-hidden="true"><span /></div>
        </div>
      </header>

      <article className="article-shell league-article">
        <section className="chapter" aria-labelledby="premier-league">
          <div className="chapter__number" aria-hidden="true">01</div>
          <div className="chapter__content">
            <h2 id="premier-league">英超</h2>
            <p className="lead">
              英超全名為「英格蘭足球超級聯賽」。1992 年，英格蘭頂級聯賽的 22 家俱樂部另組英超；目前聯賽共有 20 家俱樂部，每隊一季踢 38 場。英超以高強度身體對抗、快速攻防和激烈的積分榜競爭聞名，常被視為五大聯賽中競爭最全面的聯賽之一。
            </p>

            <div className="league-facts" aria-label="英超重點資料">
              <div><span>成立</span><strong>1992</strong></div>
              <div><span>球隊</span><strong>20</strong></div>
              <div><span>每隊場次</span><strong>38</strong></div>
            </div>

            <p>
              大家常聽到的「英超 Big Six」，指曼城、曼聯、利物浦、切爾西、兵工廠與托特納姆熱刺六家豪門。近代英超多數冠軍由這些球隊取得；2015–16 賽季萊斯特城奇蹟奪冠，則是最著名的例外之一。
            </p>

            <div className="club-profiles">
              <section className="club-profile">
                <div className="club-profile__heading"><span>01</span><h3>曼城</h3><small>藍月亮</small></div>
                <p>曼城位於曼徹斯特，別稱「藍月亮」。球隊在 2017–18 到 2023–24 的七個賽季中拿下六座英超冠軍，但近兩季進入陣容換血期；功勳主帥 Pep Guardiola 也在 2026 年夏天結束十年執教。目前陣中的球星有法國的Cherki、英格蘭的Guéhi、O&apos;Reilly、比利時的Doku、西班牙的金球先生Rodri，當然還有各位最喜歡的哈蘭德。所以各位要等哈蘭德不用等4年，等4週就可以在英超見到他了。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>02</span><h3>曼聯</h3><small>紅魔</small></div>
                <p>曼聯，跟曼城一樣位於曼徹斯特，別稱「紅魔」。曼聯跟曼城就是同城死敵，每年至少會有兩次的曼特斯特德比。新手請記住一個點：當有人問你「曼徹斯特的天空是什麼顏色？」時，直接回答藍色就可以了(笑)。曼聯是英格蘭最有歷史底蘊的一支球隊，是奪過最多英格蘭頂級聯賽冠軍的球隊之一。也是最多次英超冠軍的俱樂部，沒有之一。這裡也是唯一一個C羅曾經效力2次的球隊，目前陣中的世界盃球星有葡萄牙的B費、巴西的Cunha、比利時的Tielemans以及阿根廷的Lisandro Martínez。不要問我說怎麼沒介紹Mbeumo、Mason Mount，我只能說誰叫他們沒參加世界盃。好啦之後我會專門介紹這些沒參加世界盃的球星。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>03</span><h3>利物浦</h3><small>紅軍</small></div>
                <p>利物浦，是以城市名當作俱樂部隊名的球隊，別稱「紅軍」。紅軍利物浦跟紅魔曼聯的對決也被稱為「雙紅會」。利物浦跟曼聯都奪過最多英格蘭頂級聯賽冠軍的球隊。這邊解釋一下什麼是英格蘭頂級聯賽，前面有提到英超是1992年創立的，在此之前的英甲是英格蘭層級最高的聯賽。因此許多人會把1992年後的英超跟1992年前的英甲合稱為英格蘭頂級聯賽。回到利物浦，利物浦在24-25年的賽季奪得英超冠軍。也在那一年創下了英超單一轉會窗花費紀錄，總支出達4.84億歐元。目前陣中的球星有德國的Wirtz、荷蘭隊長Virgil van Dijk、巴西的Alisson Becker以及阿根廷的Mac Allister，陣中的傳奇球星Salah在這賽季結束後已經離隊。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>04</span><h3>切爾西</h3><small>藍軍</small></div>
                <p>切爾西位於倫敦，別稱「藍軍」。球隊近年經歷成績起伏，2025–26 賽季以英超第十名作收；Xabi Alonso 在 2026 年 7 月接任總教練，年輕陣容的下一步值得觀察。目前陣中的主要球員有英格蘭的Reece James、葡萄牙的Pedro Neto還有大家最喜歡的Enzo Fernández。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>05</span><h3>兵工廠</h3><small>槍手</small></div>
                <p>兵工廠，一樣位於倫敦，別稱「槍手」，也有人叫他「阿森納」跟「英超角球隊」。兵工廠在角球教練Nicolas Jover的帶領奪得今年的英超冠軍。在英超，他們靠角球砸死其他球隊。在歐冠，他們的鐵桶陣讓Simeone自嘆不如。除此之外，他們的平均顏值也是全歐洲最頂尖的。目前陣中的著名球星有英格蘭的Declan Rice、瑞典神鋒Gyökeres、德國的Kai Havertz、挪威的Martin Ødegaard以及西班牙的奪冠功臣Merino。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>06</span><h3>托特納姆熱刺</h3><small>熱刺</small></div>
                <p>托特納姆熱刺，一樣是眾多倫敦俱樂部之一，簡稱熱刺。與兵工廠的對決被稱為「北倫敦德比」。上賽季在英超排名「第四」，至於是從哪邊數過來的我就不多說了。幾乎整條後防線包辦世界盃的4強，堪稱全英超最頂的後防線(笑)。目前陣中主力球員有英格蘭的Spence、西班牙的Pedro Porro、阿根廷的Romero、荷蘭的van de Ven。</p>
              </section>
            </div>
          </div>
        </section>

        <section className="chapter chapter--laliga" aria-labelledby="la-liga">
          <div className="chapter__number" aria-hidden="true">02</div>
          <div className="chapter__content">
            <h2 id="la-liga">西甲</h2>
            <p className="lead">
              西甲全名為「西班牙甲級足球聯賽」。與英超的高對抗風格不同，西甲更強調技術、控球與團隊配合。最著名的兩支球隊，是來自加泰隆尼亞的巴塞隆納與代表馬德里的皇家馬德里；兩隊交鋒就是大名鼎鼎的「國家德比」。除了皇薩，馬德里競技、畢爾包競技與比亞雷亞爾也都是實力不俗的勁旅。
            </p>

            <div className="club-profiles club-profiles--laliga">
              <section className="club-profile">
                <div className="club-profile__heading"><span>01</span><h3>巴塞隆納</h3><small>巴薩</small></div>
                <p>巴塞隆納，簡稱「巴薩」，是位於加泰隆尼亞的俱樂部，是世界上最著名的俱樂部之一。紅藍相間是他們的招牌主場球衣，球王Messi、足球精靈小羅、最後的森巴舞者Neymar都曾在此效力。球隊以Tiki Taka傳控戰術為基底，近年在德國教練Hansi Flick的加入下融入了德式足球的高壓逼搶，這兩個賽季在國內大殺四方。陣中有許多名西班牙球員，包括Lamine Yamal、Ferran Torres、Dani Olmo、Pedri、Gavi、Pau Cubarsí等，還有法國的Koundé、荷蘭的Frenkie de Jong、巴西的Raphinha以及剛轉會過來的Anthony Gordon(英格蘭)。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>02</span><h3>皇家馬德里</h3><small>銀河戰艦</small></div>
                <p>皇家馬德里，位於馬德里，別稱「銀河戰艦」，也有人叫它「皇Drama德里」。是贏得最多西甲冠軍跟歐冠冠軍的俱樂部，但最令他們自豪的是他們擁有一名球員代表西班牙在世界盃參賽。在這裡，球員除了在正式比賽上場踢足球以外，在場下他們會彼此進行拳擊交流。傳奇球星C羅、Modrić曾在此效力，目前陣中的球員有法國的Kylian Mbappé、Tchouaméni、Konaté，巴西的Vinícius、Endrick，摩洛哥的Brahim Díaz、土耳其的Güler、英格蘭的Jude Bellingham、葡萄牙的B席等。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>03</span><h3>馬德里競技</h3><small>床單軍團</small></div>
                <p>馬德里競技同樣位於馬德里，別稱「床單軍團」。球隊在 Diego Simeone 長年帶領下，以緊密防守、快速轉換與強烈比賽性格著稱，近年陣中阿根廷色彩也愈來愈濃。目前陣中有小蜘蛛Julián Alvarez、關係戶Giuliano Simeone、Thiago Almada、Molina，西班牙的Álex Baena、Llorente，還有這次世界盃爆紅的挪威7號  Sørloth。</p>
              </section>
            </div>
          </div>
        </section>

        <section className="chapter" aria-labelledby="bundesliga">
          <div className="chapter__number" aria-hidden="true">03</div>
          <div className="chapter__content">
            <h2 id="bundesliga">德甲</h2>
            <p className="lead">
              德甲全名為「德國甲級足球聯賽」，主打主打大開大合、高節奏的攻防轉換 ，這裡的場均進球數是五大聯賽最高的，很適合喜歡看進球的球迷觀看。除了比賽風格，這裡也是最能感受球場氛圍的聯賽。拜仁慕尼黑、多特蒙德等球隊在主場比賽時，球迷整場90分鐘都會非常熱情地唱歌、跳舞。
            </p>

            <div className="club-profiles">
              <section className="club-profile">
                <div className="club-profile__heading"><span>01</span><h3>拜仁慕尼黑</h3><small>拜仁</small></div>
                <p>拜仁慕尼黑，簡稱「拜仁」，也有人叫它「南大王」。在德甲，它是絕對的霸主，曾經創下德甲11連霸的紀錄。在歐冠，拜仁成為4強的代名詞，與皇馬、巴薩並稱為「21世紀最強的三個俱樂部」。前場有Olise(法國)、Kane(英格蘭) 、Luis Diaz(哥倫比亞) 組成的三叉戟 球隊進攻火力旺盛，上賽季34場德甲進了122球。目前陣中德國人居多，有德國隊長Kimmich 、門神Neuer 、中後衛Jonathan Tah 、新星Jamal Musiala ，還有加拿大的左邊衛Alphonso Davies 、法國的中後衛Upamecano 、南韓的金玟哉。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>02</span><h3>多特蒙德</h3><small>大黃蜂</small></div>
                <p>多特蒙德，別稱「大黃蜂」。著名的魔鬼主場可以營造出最有震懾力的布條。此外，多特蒙德還是名副其實的「巨星搖籃」，英格蘭的Jude Bellingham 、挪威的Erling Haaland 、摩洛哥的Achraf Hakimi 、法國的Dembélé 皆是多特出品。目前陣中有瑞士國門Kobel 、德國的Schlotterbeck 等球星。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>03</span><h3>RB萊比錫</h3></div>
                <p>RB萊比錫，跟多特一樣靠著買進潛力新星，然後高價賣出。克羅埃西亞的左邊衛Gvardiol 、法國的Upamecano(現在在拜仁) 、西班牙的進攻中場Dani Olmo 皆在這裡踢出身價。目前陣中有挪威邊鋒Nusa 等球員。</p>
              </section>
            </div>
          </div>
        </section>

        <section className="chapter" aria-labelledby="serie-a">
          <div className="chapter__number" aria-hidden="true">04</div>
          <div className="chapter__content">
            <h2 id="serie-a">義甲</h2>
            <p className="lead">
              義甲全名為「義大利甲級足球聯賽」， 這裡以嚴密的防守陣型著稱，場均進球數在五大聯賽敬陪末座。正因為緩慢的進攻節奏，這裡吸引了許多不想離開歐洲的老將加盟，像是魔笛Luka Modrić 、德布勞內等球星。因為本人對義甲的球隊非常不了解，所以基本上只做球星介紹
            </p>

            <div className="club-profiles">
              <section className="club-profile">
                <div className="club-profile__heading"><span>01</span><h3>國際米蘭</h3><small>藍黑軍團</small></div>
                <p>國際米蘭，別稱「藍黑軍團 」，是近年義甲最頂尖的豪門，最近3個賽季兩度奪得義甲冠軍，也曾在2023年跟2025年殺進歐冠決賽。主場聖西羅球場是歐洲最著名的球場之一，也是2026米蘭冬奧開幕式的舉辦場地，不過最近好像要拆掉重建的樣子。目前國米的陣中有阿根廷前鋒Lautaro Martínez 、法國的Thuram 、英格蘭的John Stones 、瑞士後衛Akanji 。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>02</span><h3>AC米蘭</h3></div>
                <p>AC米蘭，義大利最有底蘊的豪門之一，歐冠奪過7次冠軍(僅次於皇馬的15次)。和國際米蘭合稱為「米蘭雙雄」，兩隊共用一個聖西羅球場作為主場。目前陣中有克羅埃西亞傳奇Luka Modrić 、美國隊長Pulisic 、葡萄牙的左邊鋒Rafael Leão 、前鋒Gonçalo Ramos 、法國中場Rabiot 、門將Maignan 。</p>
              </section>

              <section className="club-profile">
                <div className="club-profile__heading"><span>03</span><h3>尤文圖斯</h3><small>老婦人</small></div>
                <p>尤文圖斯，別稱「老婦人」，標誌配色是黑白相間。尤文圖斯是義甲奪冠次數最多的豪門(36次義甲冠軍)，歷史底蘊深厚。球隊實力在2010年代達到頂峰，2011/12 至 2019/20 賽季完成義甲九連霸，歐冠也多次殺入決賽。目前陣中有土耳其新星Yıldız 、葡萄牙的Francisco Conceição 、加拿大前鋒Jonathan David 、美國的Weston McKennie 。</p>
              </section>
            </div>
          </div>
        </section>

        <section className="chapter" aria-labelledby="ligue-1">
          <div className="chapter__number" aria-hidden="true">05</div>
          <div className="chapter__content">
            <h2 id="ligue-1">法甲</h2>
            <p className="lead">
              法甲全名為「法國甲級足球聯賽」，法甲的競爭力是五大聯賽中最低的，跟德甲一樣都是一家俱樂部獨大的情況，但這裡也是龐大的球星工廠，每年都有許多球員轉會至其他歐洲豪門。當今的世界巨星Kylian Mbappé 就是在法甲出道的，還有葡萄牙的Bernardo Silva(摩納哥) 、法國的Tchouaméni(摩納哥)、Cherki(里昂) 都是成名於法甲然後轉會到其他五大聯賽的豪門。
            </p>

            <div className="club-profiles">
              <section className="club-profile">
                <div className="club-profile__heading"><span>01</span><h3>巴黎聖日耳曼</h3><small>PSG</small></div>
                <p>巴黎聖日耳曼，簡稱「大巴黎」或「PSG」。PSG長期壟斷法甲冠軍，但在歐冠賽場卻一直沒能成功奪冠。所幸在Mbappé離開後成為了當今歐洲最強的球隊，在近兩個賽季完成歐冠二連霸的偉業。目前陣中以法國人居多，有金球先生Dembélé 、盤帶型邊鋒Désiré Doué 、速度型邊鋒Barcola 、中場新星Zaïre-Emery ，還有葡萄牙的左邊衛Nuno Mendes、中場Vitinha 、João Neves 、西班牙的Fabián Ruiz 、巴西後衛Marquinhos 、摩洛哥的右後衛Achraf Hakimi ，還有......好了講不完了反正PSG的陣容真的很強。啊...漏掉了左邊鋒第一人K77(Kvaratskhelia)，他沒參加世界盃真的可惜(大家可以挑戰唸一下它的名字)。</p>
              </section>
            </div>
          </div>
        </section>
      </article>
      </main>
    </>
  );
}
