import {describe,expect,it} from "vitest";
import {canPickLineAttributionRow,centeredTextLineTop,estimateTextLineHeight,lowerTextLineIndex,parseGoToLine,parseSourceLines,textLineOffsets} from "../apps/web/src/files/text-preview-layout";

describe("parseSourceLines",()=>{
	it("returns one empty line for empty text",()=>{expect(parseSourceLines("")).toEqual([{start:0,end:0}]);});
	it("keeps LF boundaries and a trailing empty line",()=>{expect(parseSourceLines("a\nb\n")).toEqual([{start:0,end:1},{start:2,end:3},{start:4,end:4}]);});
	it("keeps consecutive blank lines",()=>{expect(parseSourceLines("a\n\n\nb")).toHaveLength(4);});
	it("splits CRLF as one separator",()=>{expect(parseSourceLines("a\r\nb")).toEqual([{start:0,end:1},{start:3,end:4}]);});
	it("splits bare CR as one separator",()=>{expect(parseSourceLines("a\rb")).toEqual([{start:0,end:1},{start:2,end:3}]);});
	it("handles mixed separators",()=>{expect(parseSourceLines("a\nb\r\nc\rd")).toHaveLength(4);});
	it("preserves offsets for source slicing",()=>{const text="one\ntwo\nthree";const lines=parseSourceLines(text);expect(lines.map(l=>text.slice(l.start,l.end))).toEqual(["one","two","three"]);});
});
describe("parseGoToLine",()=>{
	it("accepts plain and signed integers",()=>{expect(parseGoToLine("5")).toBe(5);expect(parseGoToLine("  12  ")).toBe(12);expect(parseGoToLine("-3")).toBe(-3);expect(parseGoToLine("+7")).toBe(7);});
	it("rejects blank",()=>{expect(parseGoToLine("")).toBeNull();expect(parseGoToLine("   ")).toBeNull();});
	it("rejects fractions and exponents",()=>{expect(parseGoToLine("2.5")).toBeNull();expect(parseGoToLine("1e3")).toBeNull();});
	it("rejects non-numeric text",()=>{expect(parseGoToLine("abc")).toBeNull();expect(parseGoToLine("3a")).toBeNull();});
	it("rejects unsafe integers",()=>{expect(parseGoToLine("99999999999999999999")).toBeNull();});
});

describe("canPickLineAttributionRow",()=>{
	it("accepts real logical lines and rejects the phantom trailing row",()=>{
		expect(canPickLineAttributionRow(1,1)).toBe(true);
		expect(canPickLineAttributionRow(3,3)).toBe(true);
		expect(canPickLineAttributionRow(4,3)).toBe(false);
		expect(canPickLineAttributionRow(0,3)).toBe(false);
	});
});

describe("estimateTextLineHeight",()=>{
	const lines=parseSourceLines("short\nthis line is twenty one\n");
	const base={lines,wrap:true,measured:new Map<number,number>(),widthGuess:100,lineHeight:20,charWidth:10};
	it("uses one exact row height without wrapping",()=>{
		expect(estimateTextLineHeight({...base,wrap:false},1)).toBe(20);
	});
	it("estimates wrapped rows from the current width and character width",()=>{
		expect(estimateTextLineHeight(base,0)).toBe(20);
		expect(estimateTextLineHeight(base,1)).toBe(60);
	});
	it("uses measured heights but never shrinks below one row",()=>{
		expect(estimateTextLineHeight({...base,measured:new Map([[1,75]])},1)).toBe(75);
		expect(estimateTextLineHeight({...base,measured:new Map([[1,2]])},1)).toBe(20);
	});
});

describe("textLineOffsets and lowerTextLineIndex",()=>{
	it("accumulates exact prefix heights",()=>{
		const layout=textLineOffsets(3,index=>[10,20,30][index]!);
		expect(Array.from(layout.prefix)).toEqual([0,10,30,60]);
		expect(layout.fullHeight).toBe(60);
	});
	it("uses strict bottom-edge ownership at row boundaries",()=>{
		const {prefix}=textLineOffsets(3,()=>10);
		expect(lowerTextLineIndex(prefix,3,0)).toBe(0);
		expect(lowerTextLineIndex(prefix,3,9)).toBe(0);
		expect(lowerTextLineIndex(prefix,3,10)).toBe(1);
		expect(lowerTextLineIndex(prefix,3,30)).toBe(3);
	});
});

describe("centeredTextLineTop",()=>{
	const {prefix}=textLineOffsets(5,()=>10);
	it("centers a middle row in the viewport",()=>{
		expect(centeredTextLineTop(prefix,5,2,10,10)).toBe(20);
	});
	it("clamps centered rows to the virtual scroll range",()=>{
		expect(centeredTextLineTop(prefix,5,0,10,10)).toBe(0);
		expect(centeredTextLineTop(prefix,5,4,10,10)).toBe(40);
	});
	it("does not scroll when the content fits the viewport",()=>{
		expect(centeredTextLineTop(prefix,5,2,10,100)).toBe(0);
	});
});
