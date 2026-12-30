using System.Globalization;

/// <summary>실험 장치 하나의 배치와 치수. Sculta 코드와 충돌체를 같은 값에서 만든다.</summary>
public struct Fixture { public bool On; public double X, Z, Yaw, P1, P2, P3; }

/// <summary>배치할 때만 Y축을 없애 GJK로 바닥에 투영한 두 형상의 간격을 잰다.</summary>
internal readonly struct Footprint(double x, double z, M rotation, Shape? single, List<Shape>? parts = null, double pivot = 0)
{
    // 물체는 외피 하나, 장치는 부품 목록과 시소의 경우 움직이는 판 하나를 더 쓴다.
    readonly V center = new(x, 0, z);
    readonly M basis = rotation;
    M Projection => new(basis.A, default, basis.C);
    V Origin(Shape shape) => shape == single ? new(center.X, pivot, center.Z) : center;
    int Count => (parts?.Count ?? 0) + (single == null ? 0 : 1);
    Shape this[int i] => parts != null && i < parts.Count ? parts[i] : single!;

    // GJK와 마찬가지로 단일 스레드에서 두 지지점 계산용 몸체를 재사용한다.
    static readonly Body a = new(), b = new();

    public Shape? Blocker(in Footprint other)
    {
        a.X = center; a.R = Projection;
        b.X = other.center; b.R = other.Projection;
        for (var i = 0; i < Count; i++)
        {
            a.Shape = this[i];
            for (var j = 0; j < other.Count; j++)
            {
                b.Shape = other[j];
                if (Placement.TooClose(a, b)) return b.Shape;
            }
        }
        return null;
    }

    // 거부된 배치 안쪽이 아니라, 직전 유효 배치에서 가장 가까운 상대 부품의 표면에 표시한다.
    public V PointOn(in Footprint other, Shape blocker)
    {
        a.R = basis;
        b.R = other.basis;
        b.Shape = blocker;
        b.X = other.Origin(blocker);
        var nearest = double.PositiveInfinity;
        var point = default(V);
        for (var i = 0; i < Count; i++)
        {
            a.Shape = this[i];
            a.X = Origin(a.Shape);
            var n = (b.X - a.X).Unit();
            var gap = Gjk.Distance(a, b, nearest, ref n, out _, out var surface);
            if (gap >= nearest) continue;
            nearest = gap;
            point = surface;
            if (gap <= 0) break;
        }
        return point;
    }
}

/// <summary>각 부품의 회전한 외곽을 빼고 남은 실험대 안쪽의 원점 이동 범위.</summary>
internal struct Placement()
{
    double minX = -Design.InnerX, maxX = Design.InnerX;
    double minZ = -Design.InnerZ, maxZ = Design.InnerZ;

    public void Include(Shape shape, in M rotation)
    {
        // 회전행렬의 각 행은 물체 좌표로 본 실험대 축이다. 질량중심은 대칭일 필요가 없다.
        double Extent(V axis) => V.Dot(shape.Support(axis), axis) + shape.Radius;
        minX = Math.Max(minX, Extent(-rotation.A) - Design.InnerX);
        maxX = Math.Min(maxX, Design.InnerX - Extent(rotation.A));
        minZ = Math.Max(minZ, Extent(-rotation.C) - Design.InnerZ);
        maxZ = Math.Min(maxZ, Design.InnerZ - Extent(rotation.C));
    }

    public static bool TooClose(Body a, Body b)
    {
        const double clearance = .005;
        var delta = b.X - a.X;
        var distance2 = V.Dot(delta, delta);
        var reach = a.Shape.Bound + b.Shape.Bound + clearance;
        if (distance2 > reach * reach) return false;
        var n = distance2 > 0 ? delta.Unit() : new V(1, 0, 0);
        return Gjk.Distance(a, b, clearance, ref n, out _, out _) < clearance;
    }

    public readonly double[] Place(ref double x, ref double z)
    {
        // 시소 축 돌출과 판의 두께를 위한 여유를 두고 슬라이더의 1 cm 눈금 안쪽으로 반올림한다.
        const double margin = .002;
        static double Lower(double value) => Math.Ceiling((value + margin) * 100) / 100;
        double left = Lower(minX), right = -Lower(-maxX), back = Lower(minZ), front = -Lower(-maxZ);
        x = Math.Clamp(x, left, right);
        z = Math.Clamp(z, back, front);
        return [x, z, left, right, back, front];
    }

    // 회전하는 물체의 한 계산 단계 안에서 생기는 잔여 침투와 보간 오차만 보정한다.
    public static void Contain(ref V center, Shape shape, in M rotation)
    {
        if (Math.Abs(center.X) + shape.Bound <= Design.InnerX && Math.Abs(center.Z) + shape.Bound <= Design.InnerZ) return;
        var range = new Placement();
        range.Include(shape, rotation);
        center.X = Math.Clamp(center.X, range.minX, range.maxX);
        center.Z = Math.Clamp(center.Z, range.minZ, range.maxZ);
    }
}

/// <summary>실험대와 장치의 설계. 좌표는 장치 자신의 기준이고 위쪽은 +Y이다.</summary>
public static class Design
{
    public const double Length = 4.4, Width = 2.6, Rail = .07, RailWidth = .04, Thick = .08;
    internal const double InnerX = Length / 2 - RailWidth, InnerZ = Width / 2 - RailWidth;
    public const double RampWidth = .9, PlankWidth = .5, PlankThick = .03, PlankDensity = 80, Cheek = .03, BarWidth = .9;
    public const int Deck = 0, Ramp = 1, Seesaw = 2, Obstacles = 3, Plank = 4;

    static string F(FormattableString s) => s.ToString(CultureInfo.InvariantCulture);
    static double Rise(in Fixture f) => f.P1 * Math.Tan(f.P2 * Math.PI / 180);

    public static List<Shape> Colliders(int kind, in Fixture f, double post)
    {
        var list = new List<Shape>();
        void Block(double x0, double x1, double y0, double y1, double z0, double z1) => list.Add(Shape.Box(new(x0, y0, z0), new(x1, y1, z1)));
        double l = Length / 2, w = Width / 2;
        switch (kind)
        {
            case Deck:
                Block(-l, l, -Thick, 0, -w, w);
                // 레일은 낮은 상자 대신 안쪽 면을 위로 연장한 네 평면으로 World에서 처리한다.
                Block(-l - .1, -l - .04, -Thick, post, -w, -w + .16);
                Block(-80, 80, -1, -Thick, -80, 80);
                break;
            case Ramp:
                list.Add(Shape.Prism([(-f.P1 / 2, 0), (f.P1 / 2, 0), (-f.P1 / 2, Rise(f))], -RampWidth / 2, RampWidth / 2));
                break;
            case Seesaw:
                foreach (var side in (double[])[-1, 1])
                {
                    double a = side * (PlankWidth / 2 + .015), b = a + side * Cheek;
                    list.Add(Shape.Prism([(-.13, 0), (.13, 0), (.035, f.P2 + .035), (-.035, f.P2 + .035)], Math.Min(a, b), Math.Max(a, b)));
                }
                break;
            case Obstacles:
                foreach (var (x, y, z) in Spots(f))
                    if (f.P1 == 0) Block(x - .13, x + .13, 0, y, -BarWidth / 2, BarWidth / 2);
                    else if (f.P1 == 1) list.Add(Shape.Frustum(new(x, 0, z), .045, .045, y));
                    else list.Add(Shape.Prism([(x - .1, 0), (x + .1, 0), (x + .04, y), (x - .04, y)], -BarWidth / 2, BarWidth / 2));
                break;
        }
        return list;
    }

    /// <summary>장애물의 위치와 높이. 계단은 왼쪽이 가장 높다.</summary>
    static IEnumerable<(double X, double Y, double Z)> Spots(Fixture f)
    {
        var n = (int)f.P2;
        for (var i = 0; i < n; i++)
        {
            if (f.P1 == 0) yield return ((i - (n - 1) / 2.0) * .26, f.P3 * (n - i), 0);
            else if (f.P1 == 2) yield return ((i - (n - 1) / 2.0) * .34, f.P3, 0);
            else
                for (var k = 0; k < 4 - i % 2; k++)
                    yield return ((i - (n - 1) / 2.0) * .22, f.P3, (k - (3 - i % 2) / 2.0) * .26);
        }
    }

    public static Shape PlankShape(in Fixture f) => Shape.Box(new(-f.P1 / 2, -PlankThick / 2, -PlankWidth / 2), new(f.P1 / 2, PlankThick / 2, PlankWidth / 2));

    /// <summary>같은 치수로 쓴 Sculta 코드(Z축 위, 미터).</summary>
    public static string Script(int kind, Fixture f, double post)
    {
        double l = Length, w = Width;
        switch (kind)
        {
            case Deck:
                return F($"""
                    _slab = box({l}, {w}, {Thick}, at=(0, 0, {-Thick / 2}))
                    _rail = [box({l}, {RailWidth}, {Rail + .01}, at=(0, y, {(Rail - .01) / 2})) for y in [{-w / 2 + RailWidth / 2}, {w / 2 - RailWidth / 2}]]
                    _ends = [box({RailWidth}, {w}, {Rail + .01}, at=(x, 0, {(Rail - .01) / 2})) for x in [{-l / 2 + RailWidth / 2}, {l / 2 - RailWidth / 2}]]
                    deck = _slab | mat("slate", color=(0.14, 0.155, 0.2), metallic=0.1, roughness=0.62)
                    rails = union(_rail + _ends) | mat("anodized", color=(0.42, 0.36, 0.72), metallic=0.75, roughness=0.3)
                    grid_x = union([box(0.0025, {w - .1}, 0.0006, at=(-2 + i * 0.25, 0, 0.0002)) for i in range(17)]) | mat("line", color=(0.3, 0.35, 0.47), roughness=0.7)
                    grid_y = union([box({l - .1}, 0.0025, 0.0006, at=(0, -1 + i * 0.25, 0.0001)) for i in range(9)]) | mat("line", color=(0.3, 0.35, 0.47), roughness=0.7)
                    ticks = union([box(0.005, 0.1 if i % 5 == 0 else 0.05, 0.0008, at=(-2 + i * 0.1, {-w / 2 + .1}, 0.0003)) for i in range(41)]) | mat("tick", color=(0.7, 0.74, 0.86), roughness=0.5)
                    post = box(0.06, 0.16, {post + Thick}, at=({-l / 2 - .07}, {w / 2 - .08}, {(post - Thick) / 2})) | mat("post", color=(0.24, 0.26, 0.34), metallic=0.3, roughness=0.4)
                    marks = union([box(0.002, 0.15 if i % 5 == 0 else 0.07, 0.006, at=({-l / 2 - .0395}, {w / 2 - .08}, i * 0.1)) for i in range(1, {(int)Math.Round(post * 10)})]) | mat("mark", color=(1, 0.76, 0.35), roughness=0.4, emissive=(0.5, 0.32, 0.08))
                    """);
            case Ramp:
            {
                double h = Rise(f), a = f.P2, t = a * Math.PI / 180, half = f.P1 / 2, n = Math.Floor(f.P1 / Math.Cos(t) / .1) - 1;
                double inset = Math.Min(.05, h * .16), x1 = half - inset / Math.Tan(t / 2), z1 = (x1 + half - inset) * Math.Tan(t);
                return F($"""
                    _body = extrude2d([({-half}, 0), ({half}, 0), ({-half}, {h})], {-RampWidth / 2}, {RampWidth / 2}, plane="xz")
                    _pocket = extrude2d([({-half + inset}, {inset}), ({x1}, {inset}), ({-half + inset}, {inset + z1})], -0.02, 0.02, plane="xz")
                    ramp = _body | cut(_pocket, at=[(0, {-RampWidth / 2}, 0), (0, {RampWidth / 2}, 0)]) | mat("ramp", color=(0.16, 0.5, 0.52), metallic=0.35, roughness=0.42)
                    lines = union([box(0.004, 0.8 if i % 5 == 0 else 0.12, 0.0012, rot=(0, {a}, 0), at=({half} - i * {.1 * Math.Cos(t)}, 0, i * {.1 * Math.Sin(t)})) for i in range(1, {(int)n + 1})]) | mat("ramp_mark", color=(0.72, 1, 0.92), roughness=0.4)
                    """);
            }
            case Seesaw:
            {
                double y = PlankWidth / 2 + .015 + Cheek / 2, top = f.P2 + .035;
                return F($"""
                    _cheek = extrude2d([(-0.13, 0), (0.13, 0), (0.035, {top}), (-0.035, {top})], {-Cheek / 2}, {Cheek / 2}, plane="xz")
                    stand = union([_cheek | move(0, {-y}, 0), _cheek | move(0, {y}, 0)]) | mat("stand", color=(0.95, 0.62, 0.22), metallic=0.4, roughness=0.36)
                    axle = cyl(0.009, {PlankWidth + .03 + 2 * Cheek + .002}, segs=24, axis=y, at=(0, 0, {f.P2})) | mat("steel", color=(0.75, 0.78, 0.85), metallic=0.95, roughness=0.2)
                    """);
            }
            case Plank:
                return F($"""
                    plank = box({f.P1}, {PlankWidth}, {PlankThick}) | mat("plank", color=(0.86, 0.88, 0.94), metallic=0.15, roughness=0.5)
                    bands = union([box(0.05, {PlankWidth - .02}, 0.001, at=(x, 0, {PlankThick / 2})) for x in [{-f.P1 / 2 + .08}, 0, {f.P1 / 2 - .08}]]) | mat("band", color=(0.95, 0.62, 0.22), roughness=0.45)
                    """);
            default:
            {
                var parts = Spots(f).Select(s => f.P1 switch
                {
                    0 => F($"box(0.26, {BarWidth}, {s.Y}, at=({s.X}, 0, {s.Y / 2}))"),
                    1 => F($"cyl(0.045, {s.Y}, segs=40, at=({s.X}, {s.Z}, {s.Y / 2}))"),
                    _ => F($"extrude2d([({s.X - .1}, 0), ({s.X + .1}, 0), ({s.X + .04}, {s.Y}), ({s.X - .04}, {s.Y})], {-BarWidth / 2}, {BarWidth / 2}, plane=\"xz\")")
                });
                return $"obstacles = union([{string.Join(", ", parts)}]) | mat(\"obstacle\", color=(0.78, 0.3, 0.42), metallic=0.25, roughness=0.42)";
            }
        }
    }
}
