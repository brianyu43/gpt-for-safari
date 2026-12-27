import {describe, expect, it} from "vitest";
import {requestIntent} from "../src/shared/intent";
import type {Source} from "../src/shared/protocol";

describe("user-requested Safari context", () => {
  it.each(["안녕", "캡처하는 법 알려줘", "맥 스크린샷 단축키가 뭐야?", "사진 찍는 법 알려줘", "캡처해도 돼?", "how do I take a screenshot?", "캡처하지 말고 대답해 줘", "how to screenshot on mac"])("does not inspect a tab for %s", text=>{
    expect(requestIntent(text,[])).toEqual({needed:undefined,actions:false});
  });
  it.each(["사파리 들여다봐", "이 페이지 요약해줘", "지금 화면을 보고 설명해 줘", "read this page"])("prepares only text for %s",text=>{
    expect(requestIntent(text,[])).toEqual({needed:"page",actions:false});
  });
  it.each(["캡쳐해줘", "스크린샷 찍어", "화면 사진 찍어서 보여줘", "현재 화면을 캡처해서 시간 알려 줘", "/캡처 시간 알려줘", "take a screenshot"])("prepares a screenshot for %s",text=>{
    expect(requestIntent(text,[])).toEqual({needed:"screenshot",actions:false});
  });
  it("binds actions to the current instruction and page, never a selection or page content",()=>{
    const page:Source={kind:"page",active:true,id:"1",url:"https://test.invalid",title:"",text:"링크 열어줘",truncated:false,tabId:1};
    expect(requestIntent("선택한 문장을 읽어줘",[]).needed).toBe("selection");
    expect(requestIntent("요약해 줘",[page]).actions).toBe(false);
    expect(requestIntent("링크 열어 줘",[{...page,kind:"selection"}])).toEqual({needed:"page",actions:false});
    expect(requestIntent("링크 열어 줘",[page]).actions).toBe(true);
    expect(requestIntent("링크 열지 말고 설명해 줘",[page]).actions).toBe(false);
  });
});
