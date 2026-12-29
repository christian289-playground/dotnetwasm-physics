using System.Runtime.CompilerServices;

/// <summary>배정밀도 벡터. 위쪽은 +Y, 단위는 미터.</summary>
public struct V(double x, double y, double z)
{
    public double X = x, Y = y, Z = z;
    const MethodImplOptions Fast = MethodImplOptions.AggressiveInlining;
    [MethodImpl(Fast)] public static V operator +(V a, V b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    [MethodImpl(Fast)] public static V operator -(V a, V b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    [MethodImpl(Fast)] public static V operator -(V a) => new(-a.X, -a.Y, -a.Z);
    [MethodImpl(Fast)] public static V operator *(V a, double s) => new(a.X * s, a.Y * s, a.Z * s);
    [MethodImpl(Fast)] public static double Dot(V a, V b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;
    [MethodImpl(Fast)] public static V Cross(V a, V b) => new(a.Y * b.Z - a.Z * b.Y, a.Z * b.X - a.X * b.Z, a.X * b.Y - a.Y * b.X);
    public readonly double Length => Math.Sqrt(X * X + Y * Y + Z * Z);
    public readonly V Unit() { var l = Length; return l > 1e-12 ? this * (1 / l) : new(0, 1, 0); }
}

public struct Q(double x, double y, double z, double w)
{
    public double X = x, Y = y, Z = z, W = w;
    public static Q Axis(V n, double angle) { var s = Math.Sin(angle / 2); return new(n.X * s, n.Y * s, n.Z * s, Math.Cos(angle / 2)); }
    public static Q operator *(Q a, Q b) => new(
        a.W * b.X + a.X * b.W + a.Y * b.Z - a.Z * b.Y,
        a.W * b.Y - a.X * b.Z + a.Y * b.W + a.Z * b.X,
        a.W * b.Z + a.X * b.Y - a.Y * b.X + a.Z * b.W,
        a.W * b.W - a.X * b.X - a.Y * b.Y - a.Z * b.Z);
    public readonly Q Unit() { var k = 1 / Math.Sqrt(X * X + Y * Y + Z * Z + W * W); return new(X * k, Y * k, Z * k, W * k); }
}

/// <summary>3×3 행렬(행 벡터 A, B, C).</summary>
public struct M(V a, V b, V c)
{
    public V A = a, B = b, C = c;
    public static M From(Q q)
    {
        double xx = q.X * q.X, yy = q.Y * q.Y, zz = q.Z * q.Z, xy = q.X * q.Y, xz = q.X * q.Z, yz = q.Y * q.Z, wx = q.W * q.X, wy = q.W * q.Y, wz = q.W * q.Z;
        return new(new(1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)), new(2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)), new(2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)));
    }
    public static V operator *(in M m, V v) => new(V.Dot(m.A, v), V.Dot(m.B, v), V.Dot(m.C, v));
    public readonly V Back(V v) => A * v.X + B * v.Y + C * v.Z;
    public readonly M Transpose() => new(new(A.X, B.X, C.X), new(A.Y, B.Y, C.Y), new(A.Z, B.Z, C.Z));
    public static M operator *(in M m, in M n) => new(n.Back(m.A), n.Back(m.B), n.Back(m.C));
    public static M operator +(in M m, in M n) => new(m.A + n.A, m.B + n.B, m.C + n.C);
    public static M Outer(V u, double k) => new(u * (u.X * k), u * (u.Y * k), u * (u.Z * k));
    public static M Diagonal(double x, double y, double z) => new(new(x, 0, 0), new(0, y, 0), new(0, 0, z));
    /// <summary>평행축 정리: 질량 m이 d만큼 떨어졌을 때 더해지는 관성.</summary>
    public static M Shift(double m, V d) => Diagonal(m * V.Dot(d, d), m * V.Dot(d, d), m * V.Dot(d, d)) + Outer(d, -m);
    public readonly M Inverse()
    {
        V x = V.Cross(B, C), y = V.Cross(C, A), z = V.Cross(A, B);
        var k = 1 / V.Dot(A, x);
        return new M(x * k, y * k, z * k).Transpose();
    }
}

/// <summary>볼록 충돌체: 구, 각기둥(다면체), 원뿔대(축 Y). 좌표는 물체의 질량중심 기준.</summary>
public sealed class Shape
{
    public double Radius;              // 구 반지름(다른 형상은 0)
    public V Center;                   // 구 중심 또는 원뿔대 아랫면 중심
    public V[]? Points;                // 다면체 꼭짓점
    public int[][] Faces = [];
    public V[] Normals = [];
    public double R0, R1, H;           // 원뿔대
    public double Bound;               // 원점에서 가장 먼 거리
    public bool IsSphere => Radius > 0;
    const int Rim = 8;

    public static Shape Sphere(V center, double r) => new() { Center = center, Radius = r, Bound = center.Length + r };

    public static Shape Frustum(V bottom, double r0, double r1, double h) => new()
    {
        Center = bottom, R0 = r0, R1 = r1, H = h,
        Bound = Math.Max(bottom.Length + r0, (bottom + new V(0, h, 0)).Length + r1)
    };

    /// <summary>반시계 방향 xy 단면을 z 방향으로 민 각기둥.</summary>
    public static Shape Prism((double x, double y)[] profile, double z0, double z1)
    {
        var n = profile.Length;
        var points = new V[2 * n];
        for (var i = 0; i < n; i++)
        {
            points[i] = new(profile[i].x, profile[i].y, z0);
            points[i + n] = new(profile[i].x, profile[i].y, z1);
        }
        var faces = new int[n + 2][];
        faces[n] = [.. Enumerable.Range(0, n).Reverse()];
        faces[n + 1] = [.. Enumerable.Range(n, n)];
        for (var i = 0; i < n; i++) { var j = (i + 1) % n; faces[i] = [i, j, j + n, i + n]; }
        return new()
        {
            Points = points, Faces = faces, Bound = points.Max(p => p.Length),
            Normals = [.. faces.Select(f => V.Cross(points[f[1]] - points[f[0]], points[f[2]] - points[f[1]]).Unit())]
        };
    }

    public static Shape Box(V min, V max) => Prism([(min.X, min.Y), (max.X, min.Y), (max.X, max.Y), (min.X, max.Y)], min.Z, max.Z);

    public V Support(V d)
    {
        if (Points is { } points)
        {
            var best = 0; var top = double.NegativeInfinity;
            for (var i = 0; i < points.Length; i++) { var s = V.Dot(points[i], d); if (s > top) { top = s; best = i; } }
            return points[best];
        }
        if (IsSphere) return Center;
        var side = Math.Sqrt(d.X * d.X + d.Z * d.Z);
        double x = 0, z = 0;
        if (side > 1e-12) { x = d.X / side; z = d.Z / side; }
        return d.Y * H + side * (R1 - R0) > 0 ? Center + new V(x * R1, H, z * R1) : Center + new V(x * R0, 0, z * R0);
    }

    /// <summary>방향 d로 맞닿을 면(3점 이상) 또는 원뿔대 모선(2점).</summary>
    public int Feature(V d, V[] output, out V normal)
    {
        if (Points is { } points)
        {
            var best = 0; var top = double.NegativeInfinity;
            for (var i = 0; i < Normals.Length; i++) { var s = V.Dot(Normals[i], d); if (s > top) { top = s; best = i; } }
            normal = Normals[best];
            var face = Faces[best];
            for (var i = 0; i < face.Length; i++) output[i] = points[face[i]];
            return face.Length;
        }
        normal = d;
        if (IsSphere) { output[0] = Center; return 1; }
        var side = Math.Sqrt(d.X * d.X + d.Z * d.Z);
        if (Math.Abs(d.Y) < .7)
        {
            double x = d.X / side, z = d.Z / side;
            output[0] = Center + new V(x * R0, 0, z * R0);
            output[1] = Center + new V(x * R1, H, z * R1);
            return 2;
        }
        // 기울어진 밑면은 가장 낮은 테두리 점에서 시작하고, 평평하면 고정된 여덟 점을 쓴다.
        var phase = side > .01 ? Math.Atan2(d.Z, d.X) : 0;
        var up = d.Y > 0;
        double r = up ? R1 : R0, turn = up ? -1 : 1;
        for (var i = 0; i < Rim; i++)
        {
            var a = phase + turn * i * Math.Tau / Rim;
            output[i] = Center + new V(r * Math.Cos(a), up ? H : 0, r * Math.Sin(a));
        }
        normal = new(0, up ? 1 : -1, 0);
        return Rim;
    }
}

/// <summary>GJK로 두 볼록체의 최단 거리를 구한다. 겹쳤을 때만 후보 축의 최소 침투를 쓴다.</summary>
public static class Gjk
{
    static readonly V[] a = new V[5], b = new V[5], w = new V[5];
    static readonly double[] bary = new double[4], best = new double[4];
    static int count;

    public static double Distance(Body A, Body B, double limit, ref V n, out V pa, out V pb)
    {
        var skin = A.Shape.Radius + B.Shape.Radius;
        pa = A.Support(n); pb = B.Support(-n);
        a[0] = pa; b[0] = pb; w[0] = pa - pb;
        bary[0] = 1; count = 1;
        var v = w[0];
        for (var iteration = 0; iteration < 28; iteration++)
        {
            var d2 = V.Dot(v, v);
            if (d2 < 1e-13) return Overlap(A, B, skin, ref n, out pa, out pb);
            V sa = A.Support(-v), sb = B.Support(v), s = sa - sb;
            var progress = V.Dot(v, s);
            if (progress > 0 && progress > (limit + skin) * Math.Sqrt(d2)) return double.PositiveInfinity;
            if (d2 - progress <= 1e-9 * d2 + 1e-15) break;
            var repeated = false;
            for (var i = 0; i < count; i++) { var e = w[i] - s; repeated |= V.Dot(e, e) < 1e-18; }
            if (repeated) break;
            a[count] = sa; b[count] = sb; w[count++] = s;
            if (!Reduce(out v)) return Overlap(A, B, skin, ref n, out pa, out pb);
        }
        pa = pb = default;
        for (var i = 0; i < count; i++) { pa += a[i] * bary[i]; pb += b[i] * bary[i]; }
        var length = v.Length;
        n = v * (-1 / length);
        pa += n * A.Shape.Radius; pb -= n * B.Shape.Radius;
        return length - skin;
    }

    static double Overlap(Body A, Body B, double skin, ref V n, out V pa, out V pb)
    {
        var top = double.NegativeInfinity;
        V chosen = n;
        void Try(V axis)
        {
            var s = V.Dot(B.Support(-axis) - A.Support(axis), axis);
            if (s > top) { top = s; chosen = axis; }
        }
        Try(n);
        Try((B.X - A.X).Unit());
        foreach (var normal in A.Shape.Normals) Try(A.R * normal);
        foreach (var normal in B.Shape.Normals) Try(-(B.R * normal));
        if (A.Shape.H > 0) { Try(A.R * new V(0, 1, 0)); Try(A.R * new V(0, -1, 0)); }
        if (B.Shape.H > 0) { Try(B.R * new V(0, 1, 0)); Try(B.R * new V(0, -1, 0)); }
        n = chosen;
        pa = A.Support(n) + n * A.Shape.Radius; pb = B.Support(-n) - n * B.Shape.Radius;
        return top - skin;
    }

    /// <summary>단체를 원점에 가장 가까운 부분으로 줄인다. 원점을 품으면 false.</summary>
    static bool Reduce(out V v)
    {
        var nearest = double.PositiveInfinity;
        var closest = default(V);
        void Keep(double x, double y, double z, double t)
        {
            var p = w[0] * x + w[1] * y;
            if (count > 2) p += w[2] * z;
            if (count > 3) p += w[3] * t;
            var d = V.Dot(p, p);
            if (d >= nearest) return;
            nearest = d; closest = p;
            best[0] = x; best[1] = y; best[2] = z; best[3] = t;
        }
        void Put(int i, double x, int j, double y, int k, double z)
        {
            Span<double> c = [0, 0, 0, 0];
            c[i] = x; c[j] += y; if (k >= 0) c[k] += z;
            Keep(c[0], c[1], c[2], c[3]);
        }
        void Triangle(int i, int j, int k)
        {
            V A = w[i], ab = w[j] - A, ac = w[k] - A;
            double d1 = -V.Dot(ab, A), d2 = -V.Dot(ac, A);
            if (d1 <= 0 && d2 <= 0) { Put(i, 1, j, 0, k, 0); return; }
            double d3 = -V.Dot(ab, w[j]), d4 = -V.Dot(ac, w[j]);
            if (d3 >= 0 && d4 <= d3) { Put(i, 0, j, 1, k, 0); return; }
            var vc = d1 * d4 - d3 * d2;
            if (vc <= 0 && d1 >= 0 && d3 <= 0) { var t = d1 / (d1 - d3); Put(i, 1 - t, j, t, k, 0); return; }
            double d5 = -V.Dot(ab, w[k]), d6 = -V.Dot(ac, w[k]);
            if (d6 >= 0 && d5 <= d6) { Put(i, 0, j, 0, k, 1); return; }
            var vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) { var t = d2 / (d2 - d6); Put(i, 1 - t, j, 0, k, t); return; }
            var va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { var t = (d4 - d3) / (d4 - d3 + d5 - d6); Put(i, 0, j, 1 - t, k, t); return; }
            var sum = 1 / (va + vb + vc);
            Put(i, va * sum, j, vb * sum, k, vc * sum);
        }

        if (count == 2)
        {
            var e = w[1] - w[0];
            var t = Math.Clamp(-V.Dot(w[0], e) / V.Dot(e, e), 0, 1);
            Keep(1 - t, t, 0, 0);
        }
        else if (count == 3) Triangle(0, 1, 2);
        else
        {
            var outside = false;
            void Face(int i, int j, int k, int apex)
            {
                var m = V.Cross(w[j] - w[i], w[k] - w[i]);
                double origin = -V.Dot(m, w[i]), other = V.Dot(m, w[apex] - w[i]);
                if (origin * other > 0 && Math.Abs(other) > 1e-14) return;
                outside = true;
                Triangle(i, j, k);
            }
            Face(0, 1, 2, 3); Face(0, 1, 3, 2); Face(0, 2, 3, 1); Face(1, 2, 3, 0);
            if (!outside) { v = default; return false; }
        }
        v = closest;
        var kept = 0;
        for (var i = 0; i < count; i++)
        {
            if (best[i] <= 0) continue;
            a[kept] = a[i]; b[kept] = b[i]; w[kept] = w[i]; bary[kept++] = best[i];
        }
        count = kept;
        return true;
    }
}
