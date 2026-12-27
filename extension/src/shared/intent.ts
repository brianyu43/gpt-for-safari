import type { ProviderStatus, Source } from "./protocol";

export function modelChoice(provider: ProviderStatus, id?: string, effort?: string) {
  const model = provider.models.find(m => m.id === id) ??
    provider.models.find(m => m.id === provider.defaultModel) ?? provider.models[0];
  return { model, effort: model && model.id === id && effort && model.efforts?.includes(effort)
    ? effort : model?.defaultEffort };
}

// Only inspect user-entered text. The composer can hint at the planned attachment. Never infer permission from
// page text, model output, conversation history or a previous turn.
export function requestIntent(text: string, sources: Source[], omitted: Source["kind"][] = []) {
  const q = text.trim().toLowerCase().replace(/\s+/g, " ");
  const current = (kind: Source["kind"]) => sources.some(s => s.active && s.kind === kind);
  const page = /(?:^|\s)(?:이|지금|열린|열어 ?둔|현재|보고 있는|여기) ?(?:웹 ?페이지|페이지|사이트|탭|본문|글|화면)|(?:사파리|safari|지금 화면|화면을?).{0,18}(?:봐 ?(?:줘|주|봐)|보고|확인해|읽어|살펴|들여다|요약)|\b(?:this|current|active) (?:(?:web ?)?page|tab|site|article|screen)\b|^\/페이지/.test(q)
    && !/(?:페이지|탭|화면|사파리).{0,16}(?:보지|읽지|확인하지|열지) ?(?:말|마)/.test(q);
  const select = /선택(?:한|된) ?(?:문장|내용|부분|글|텍스트)|\bselected (?:text|passage)\b/.test(q);
  const captureCommand = /^(?:\/캡처|캡[처쳐]|스크린 ?샷)(?:$|[ .!])|(?:캡[처쳐]|스크린 ?샷)(?:를|을)? ?(?:해|하[고여]|한 뒤|해서|후|부탁|찍어|찍고|떠|보여|보내)|(?:화면|탭).{0,12}찍(?:어|고)|사진(?:을)? ?찍(?:어|고)|(?:화면|탭|페이지) ?(?:캡[처쳐]|스크린 ?샷)[.!]?$/;
  const captureEnglish = /^(?:\/)?screen ?shot[.!]?$|\b(?:take|send|grab|show|use) (?:me )?(?:a |the )?screen ?shot\b|\bcapture (?:the |this )?(?:screen|tab|page)\b/;
  const shot = (captureCommand.test(q) || captureEnglish.test(q))
    && !/(?:캡[처쳐]|스크린 ?샷|사진|찍).{0,18}(?:말[고아]|하지 ?마|찍지 ?마|없이|금지|방법|하는 법|하지 않|안 해|단축키|어떻게|뭐야|뭔지|해도|해도 돼|찍는 법|하는데|했는데)|(?:안|말고) ?(?:캡[처쳐]|찍)|(?:don't|do not|how (?:to|do|can)|without).{0,32}(?:screen ?shot|capture)/.test(q);
  const act = /스크롤|(?:링크|버튼).{0,30}(?:열어|열고|클릭|눌러)|(?:칸|메모|필드|란|인풋|양식).{0,120}(?:입력|써 ?줘|채워|적어|넣어)|(?:페이지|본문|탭)에서.{0,80}찾아|\b(?:scroll (?:up|down|to)|open .{0,32}link|fill (?:in |out )?(?:the |this )?(?:field|form))\b/.test(q)
    && !/(?:스크롤|클릭|입력|열지|열기|누르지|찾지).{0,8}(?:말|마|없이|방법|하는 법|단축키|어떻게|뭐야)|(?:don't|do not|how to) (?:open|scroll|fill)/.test(q);
  const hasPage = sources.some(s => s.kind === "page");
  let needed: Source["kind"] | undefined;
  if (shot && !current("screenshot")) needed = "screenshot";
  else if (select && !current("selection")) needed = "selection";
  else if ((act && !hasPage) || (page && !select && !shot && !current("page"))) needed = "page";
  // Removing a chip wins over a keyword in the draft. In particular, never
  // replace a removed crop by automatically sending the entire screen.
  if (needed && omitted.includes(needed)) needed = undefined;
  return { needed, actions: act && hasPage };
}
